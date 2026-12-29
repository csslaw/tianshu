// @effect-diagnostics nodeBuiltinImport:off -- claim uploaded bytes without following links or overwriting workspace files.
import * as NodeFSP from "node:fs/promises";
import * as NodeBuffer from "node:buffer";
import * as NodePath from "node:path";
import * as Schema from "effect/Schema";
import {
  ChatAttachmentId,
  HerdrError,
  HerdrMessage,
  getProviderAttachmentLimitError,
  type HerdrChatMessage,
  type HerdrTarget,
} from "@t3tools/contracts";
import {
  planAttachmentClaim,
  resolveAttachmentPath,
  parseAttachmentUuid,
} from "../attachmentStore.ts";
import type { NativeLaunch } from "./native.ts";

const valid = Schema.is(HerdrMessage);

const maxInlineBytes = 8192;
const startFiles = " <attachments> ";
const endFiles = " </attachments>";
const plainText = /^\.(txt|md|mdx|csv|tsv|json|jsonl|xml|yaml|yml|log|rst)$/i;

async function smallText(file: string, budget: number) {
  if (budget <= 0) return;
  const info = await NodeFSP.lstat(file).catch((e: NodeJS.ErrnoException) => {
    if (e.code !== "ENOENT") throw e;
    return undefined;
  });
  if (!info) return;
  if (!info.isFile() || (await NodeFSP.realpath(file)) !== file)
    throw new HerdrError({ reason: "attachment" });
  if (!info.size || info.size > budget) return;
  const fd = await NodeFSP.open(
    file,
    NodeFSP.constants.O_RDONLY | NodeFSP.constants.O_NONBLOCK | NodeFSP.constants.O_NOFOLLOW,
  );
  try {
    const stat = await fd.stat();
    if (!stat.isFile() || stat.ino !== info.ino || stat.dev !== info.dev || stat.size !== info.size)
      throw new HerdrError({ reason: "attachment" });
    const bytes = Buffer.alloc(stat.size);
    const { bytesRead } = await fd.read(bytes, 0, bytes.length, 0);
    if (bytesRead !== bytes.length || bytes.includes(0) || !NodeBuffer.isUtf8(bytes)) return;
    return bytes.toString("utf8");
  } finally {
    await fd.close();
  }
}

function delivery(text: string, paths: readonly string[], contents: readonly (string | null)[]) {
  const prefix = text + startFiles + paths.join(" ");
  if (contents.some(Boolean)) {
    const values = JSON.stringify({ text: contents }).replace(
      /[<>@\x7f-\x9f\u2028\u2029]/gu,
      (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"),
    );
    const body = prefix + " " + values + endFiles;
    if (valid(body)) return body;
  }
  return prefix + endFiles;
}

type SentFiles = Readonly<Record<string, NonNullable<HerdrChatMessage["attachments"]>[number]>>;

export function annotateNativeFiles(message: HerdrChatMessage, files: SentFiles) {
  if (message.role !== "user") return message;
  const index = message.text.lastIndexOf(startFiles);
  if (index < 0 || !message.text.endsWith(endFiles)) {
    const parts = message.text.split(" ");
    const previous = [];
    while (parts.length && Object.hasOwn(files, parts.at(-1)!))
      previous.unshift(files[parts.pop()!]!);
    return previous.length
      ? { ...message, text: parts.join(" ").trimEnd(), attachments: previous }
      : message;
  }
  const entries = message.text
    .slice(index + startFiles.length, -endFiles.length)
    .split(' {"text":', 1)[0]!
    .split(" ");
  const attachments = [];
  for (const entry of entries) {
    const attachment = Object.hasOwn(files, entry) ? files[entry] : undefined;
    if (!attachment) return message;
    attachments.push(attachment);
  }
  return { ...message, text: message.text.slice(0, index), attachments };
}

export async function prepareNativeFiles(
  launch: NativeLaunch,
  target: HerdrTarget,
  text: string,
  items: HerdrChatMessage["attachments"],
  signal: AbortSignal,
) {
  if (!items?.length) return text;
  const { archive, cwd } = launch;
  const attachmentsDir = archive?.attachmentsDir;
  const chat = archive?.find(target);
  if (
    !archive ||
    !chat ||
    !attachmentsDir ||
    getProviderAttachmentLimitError(items) ||
    new Set(items.map((f) => f.id)).size !== items.length
  )
    throw new HerdrError({ reason: "attachment" });
  const created: string[] = [];
  try {
    const folder = NodePath.join(cwd, ".tianshu-attachments");
    if (
      (await NodeFSP.realpath(cwd)) !== cwd ||
      (await NodeFSP.realpath(attachmentsDir)) !== attachmentsDir
    )
      throw new HerdrError({ reason: "attachment" });
    await NodeFSP.mkdir(folder, { recursive: true, mode: 0o700 });
    if ((await NodeFSP.realpath(folder)) !== folder || !(await NodeFSP.lstat(folder)).isDirectory())
      throw new HerdrError({ reason: "attachment" });
    const files: Record<string, NonNullable<HerdrChatMessage["attachments"]>[number]> = {};
    const contents: (string | null)[] = [];
    let budget = maxInlineBytes;
    for (const item of items) {
      signal.throwIfAborted();
      const plan = planAttachmentClaim({
        attachmentsDir,
        threadId: "herdr-" + chat.id,
        attachmentId: item.id,
      });
      if (!plan.ok || !item.sizeBytes || /[\p{Cc}\p{Cf}/\\]/u.test(item.name))
        throw new HerdrError({ reason: "attachment" });
      const { type, name, mimeType, sizeBytes } = item;
      const saved = { type, name, mimeType, sizeBytes, id: ChatAttachmentId.make(plan.finalId) };
      const source = await NodeFSP.lstat(plan.currentPath);
      if (
        !source.isFile() ||
        source.size !== sizeBytes ||
        (await NodeFSP.realpath(plan.currentPath)) !== plan.currentPath ||
        resolveAttachmentPath({ attachmentsDir, attachment: saved }) !== plan.finalPath
      )
        throw new HerdrError({ reason: "attachment" });
      const uuid = parseAttachmentUuid(plan.finalId);
      const ext = NodePath.extname(plan.finalPath);
      if (!uuid || !/^\.[a-z0-9]{1,10}$/.test(ext)) throw new HerdrError({ reason: "attachment" });
      const stem = Array.from(
        NodePath.parse(name)
          .name.normalize("NFC")
          .replace(/[^\p{L}\p{N}_-]+/gu, "_"),
      )
        .slice(0, 38)
        .join("");
      const leaf = (stem ? stem + "-" : "") + uuid + ext;
      // Keep the download copy separate from the editable workspace copy. A CLI must not mutate a signed asset.
      for (const path of [plan.finalPath, NodePath.join(folder, leaf)]) {
        if ((await NodeFSP.realpath(NodePath.dirname(path))) !== NodePath.dirname(path))
          throw new HerdrError({ reason: "attachment" });
        await NodeFSP.copyFile(
          path === plan.finalPath ? plan.currentPath : plan.finalPath,
          path,
          NodeFSP.constants.COPYFILE_EXCL,
        );
        created.push(path);
        await NodeFSP.chmod(path, 0o600);
      }
      files["@./.tianshu-attachments/" + leaf] = saved;
      const data =
        item.type === "file"
          ? await smallText(
              plainText.test(ext) || mimeType.startsWith("text/")
                ? plan.finalPath
                : plan.currentPath + ".txt",
              budget,
            )
          : undefined;
      contents.push(data ?? null);
      if (data) budget -= Buffer.byteLength(data);
    }
    signal.throwIfAborted();
    // A final @path can consume Enter in a native file picker. Close the attachment block explicitly.
    const body = delivery(text, Object.keys(files), contents);
    if (!valid(body)) throw new HerdrError({ reason: "attachment" });
    archive.update(target, { files: { ...archive.find(target)?.files, ...files } });
    return body;
  } catch {
    await Promise.allSettled(created.map((path) => NodeFSP.unlink(path)));
    throw new HerdrError({ reason: "attachment" });
  }
}
