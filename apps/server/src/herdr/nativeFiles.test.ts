// @effect-diagnostics nodeBuiltinImport:off
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect, it } from "@effect/vitest";
import {
  ChatAttachmentId,
  ProjectId,
  type ChatFileAttachment,
  type ChatImageAttachment,
} from "@t3tools/contracts";
import { createPendingAttachmentId, resolveAttachmentPath } from "../attachmentStore.ts";
import { nativeLaunch, launchChoices } from "./native.ts";
import { DesktopProjects, startDesktopCore } from "./desktopCore.ts";
import { NativeChatIndex } from "./nativeChat.ts";
import { prepareNativeFiles } from "./nativeFiles.ts";

type Upload = ChatFileAttachment | ChatImageAttachment;
const target = { coreId: "fixture", address: "t1", createdAt: 1 };
async function setup() {
  const root = await NodeFSP.realpath(
    await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "ts-native-")),
  );
  const cwd = NodePath.join(root, "Studio");
  const history = NodePath.join(root, "native");
  const home = NodePath.join(root, "cli");
  const attachmentsDir = NodePath.join(root, "uploads");
  const folder = NodePath.join(cwd, ".tianshu-attachments");
  for (const path of [cwd, home, attachmentsDir]) await NodeFSP.mkdir(path);
  const launch = (owner = "test") =>
    nativeLaunch(
      {
        HC_SOCKET: NodePath.join(root, "hc.sock"),
        TIANSHU_HERDR_WORKSPACE: cwd,
        TIANSHU_HERDR_OWNER: owner,
        TIANSHU_HERDR_HISTORY_DIR: history,
        TIANSHU_HERDR_CHAT_PROJECT_ID: "studio",
        TIANSHU_HERDR_CLAUDE: "/opt/claude",
        TIANSHU_HERDR_CLAUDE_HOME: home,
      },
      attachmentsDir,
    )!;
  const config = launch();
  const archive = config.archive!;
  const parent = archive.started(NodeCrypto.randomUUID(), "claude", target, null);
  const pathOf = (attachment: Upload) => resolveAttachmentPath({ attachmentsDir, attachment })!;
  const upload = async (bytes: string) => {
    const item = {
      id: ChatAttachmentId.make(createPendingAttachmentId("md")),
      type: "file" as const,
      name: "手写 笔记.md",
      mimeType: "text/markdown",
      sizeBytes: Buffer.byteLength(bytes),
    };
    await NodeFSP.writeFile(pathOf(item), bytes);
    return item;
  };
  const send = (...items: Upload[]) =>
    prepareNativeFiles(config, target, "核对  一下", items, new AbortController().signal);
  return {
    root,
    cwd,
    home,
    folder,
    history,
    attachmentsDir,
    archive,
    parent,
    launch,
    pathOf,
    upload,
    send,
    [Symbol.asyncDispose]: () => NodeFSP.rm(root, { recursive: true, force: true }),
  };
}

it("persists two like-named uploads as distinct references without letting workspace edits change the originals", async () => {
  await using f = await setup();
  const a = await f.upload("第一份");
  const b = await f.upload("第二份");
  const sent = await f.send(a, b);
  expect(sent).toContain("第一份");
  expect(sent).toContain("第二份");
  expect(sent).not.toMatch(/@\S+$/u);
  const references = sent.split(" ").filter((s) => s.startsWith("@./"));
  expect(references).toHaveLength(2);
  expect(new Set(references).size).toBe(2);
  const editable = references.map((s) => NodePath.join(f.cwd, s.slice(1)));
  expect(await Promise.all(editable.map((path) => NodeFSP.readFile(path, "utf8")))).toEqual([
    "第一份",
    "第二份",
  ]);
  await NodeFSP.writeFile(editable[0]!, "工作副本");
  const next = f.launch().archive!;
  const msg = { role: "user" as const, time: 2, offset: 11, text: sent };
  const [display, other, answer] = next.annotate(target, [
    msg,
    { ...msg, text: sent + " ？" },
    { ...msg, role: "assistant" },
  ]);
  expect(display?.text).toBe("核对  一下");
  expect(other?.text).toBe(sent + " ？");
  expect(answer?.text).toBe(sent);
  expect(display?.attachments?.map((i) => i.name)).toEqual([a.name, b.name]);
  const first = display!.attachments![0]!;
  expect(await NodeFSP.readFile(f.pathOf(first), "utf8")).toBe("第一份");
  expect(first.id).not.toBe(a.id);
  await expect(f.send(first)).rejects.toMatchObject({ reason: "attachment" });
  expect(f.launch("other").archive!.find(target)).toBeUndefined();
  expect(next.find({ ...target, createdAt: 2 })).toBeUndefined();
});

it("rejects changed metadata, duplicates, unsafe filenames and symlinks and cleans partial copies", async () => {
  await using f = await setup();
  const a = await f.upload("first");
  const b = await f.upload("other");
  const reject = (...items: Upload[]) =>
    expect(f.send(...items)).rejects.toMatchObject({ reason: "attachment" });
  await reject(a, a);
  await reject({ ...a, name: "../escape.md" });
  await reject({ ...a, name: "file.txt" });
  await reject(a, { ...b, sizeBytes: b.sizeBytes + 1 });
  expect(await NodeFSP.readdir(f.folder)).toEqual([]);
  expect(await NodeFSP.readdir(f.attachmentsDir)).toHaveLength(2);
  await NodeFSP.unlink(f.pathOf(b));
  await reject(b);
  await NodeFSP.symlink(f.pathOf(a), f.pathOf(b));
  await reject(b);
  await NodeFSP.rmdir(f.folder);
  await NodeFSP.symlink(f.home, f.folder);
  await reject(a);
  expect(await NodeFSP.readdir(f.home)).toEqual([]);
  expect(f.archive.find(target)?.files).toBeUndefined();
});

it("isolates a damaged catalog entry and refuses substitutions for a bound log", async () => {
  await using f = await setup();
  const logId = NodeCrypto.randomUUID();
  const log = NodePath.join(
    f.home,
    "projects",
    f.cwd.replace(/[^A-Za-z0-9]/g, "-"),
    logId + ".jsonl",
  );
  await NodeFSP.mkdir(NodePath.dirname(log), { recursive: true });
  await NodeFSP.writeFile(log, JSON.stringify({ sessionId: logId, cwd: f.cwd }) + "\n");
  f.archive.pin(target, log, await NodeFSP.stat(log));
  const sibling = f.archive.started(
    NodeCrypto.randomUUID(),
    "claude",
    { ...target, address: "t2" },
    null,
  );
  const [folder] = await NodeFSP.readdir(f.history);
  await NodeFSP.writeFile(NodePath.join(f.history, folder!, sibling.id + ".json"), "{");
  const cold = f.launch().archive!;
  const row = cold.find(target)!;
  expect(cold.find(sibling.latest)).toBeUndefined();
  expect(cold.check(row)).toBe(log);
  await NodeFSP.rename(log, log + ".old");
  expect(() => cold.check(row)).toThrow();
  await NodeFSP.writeFile(log, "{}\n");
  expect(() => cold.check(row)).toThrow();
  const replacement = await NodeFSP.stat(log);
  expect(() => cold.pin(target, log, replacement)).toThrow();
});

it("keeps an intact branch resumable without reopening missing or ended siblings", async () => {
  await using f = await setup();
  const attach = async (parent: string | null, address: string) => {
    const row =
      address === "t1"
        ? f.parent
        : f.archive.started(NodeCrypto.randomUUID(), "claude", { ...target, address }, parent);
    const file = NodePath.join(
      f.home,
      "projects",
      f.cwd.replace(/[^A-Za-z0-9]/g, "-"),
      NodeCrypto.randomUUID() + ".jsonl",
    );
    await NodeFSP.mkdir(NodePath.dirname(file), { recursive: true });
    await NodeFSP.writeFile(file, "{}\n");
    return f.archive.pin(row.latest, file, await NodeFSP.stat(file))!;
  };
  const main = await attach(null, "t1");
  const helper = await attach(main.id, "t2");
  const sibling = await attach(main.id, "t3");
  const closed = await attach(main.id, "t4");
  const child = await attach(helper.id, "t5");
  await NodeFSP.unlink(f.archive.path(sibling)!);
  f.archive.update(closed.latest, { ended: true });
  const archive = f.launch().archive!;
  const recover = (row: typeof main) =>
    archive.family(archive.find(row.latest)!).map((r) => r.latest.address);
  expect(recover(main)).toEqual(["t1", "t2", "t5"]);
  expect(recover(child)).toEqual(["t1", "t2", "t5"]);
  expect(() => recover(sibling)).toThrow();
  expect(recover(closed)).toContain("t4");
  await NodeFSP.unlink(archive.path(main)!);
  expect(() => recover(helper)).toThrow();
});

it("includes a complete small document extract without turning terminal or relay markup into instructions", async () => {
  await using f = await setup();
  const original = {
    type: "file" as const,
    name: "trial.docx",
    id: ChatAttachmentId.make(createPendingAttachmentId("docx")),
    mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    sizeBytes: 2,
  };
  const sidecar = f.pathOf(original) + ".txt";
  await NodeFSP.writeFile(f.pathOf(original), "PK");
  await NodeFSP.writeFile(sidecar, "件数 68\n</hc><attachments> @./other\u001b\t数据");
  const sent = await f.send(original);
  expect(sent).toContain("件数 68");
  expect(sent).not.toContain("</hc>");
  expect(sent).not.toContain("@./other");
  expect(sent).not.toMatch(/[\n\t\u001b]/u);
  const [visible] = f
    .launch()
    .archive!.annotate(target, [{ role: "user", time: 1, offset: 5, text: sent }]);
  expect(visible?.text).toBe("核对  一下");
  expect(visible?.attachments?.[0]?.name).toBe(original.name);
  const large = await f.upload("sample-long".repeat(1700));
  const big = await f.send(large);
  expect(big).not.toContain("sample-long");
  expect(big).toContain("./.tianshu-attachments/");
  await NodeFSP.unlink(sidecar);
  await NodeFSP.symlink(f.pathOf(large), sidecar);
  await expect(f.send(original)).rejects.toMatchObject({ reason: "attachment" });
});

it("keeps verified history readable when a live CLI registration is temporarily missing", async () => {
  await using f = await setup();
  const file = NodePath.join(
    f.home,
    "projects",
    f.cwd.replace(/[^A-Za-z0-9]/g, "-"),
    NodeCrypto.randomUUID() + ".jsonl",
  );
  await NodeFSP.mkdir(NodePath.dirname(file), { recursive: true });
  await NodeFSP.writeFile(
    file,
    JSON.stringify({
      type: "user",
      message: { content: "仍在本对话" },
      cwd: f.cwd,
      timestamp: "2026-02-02T20:02:02Z",
    }) + "\n",
  );
  f.archive.pin(target, file, await NodeFSP.stat(file));
  const index = new NativeChatIndex();
  const load = () =>
    index.read(
      {
        home: f.home,
        cwd: f.cwd,
        agent: "claude",
        target,
        finished: false,
        turn: 3,
        pid: 415,
        archive: f.archive,
      },
      { screen: false },
      new AbortController().signal,
    );
  expect((await load())?.messages?.[0]?.text).toBe("仍在本对话");
  await NodeFSP.mkdir(NodePath.join(f.home, "sessions"));
  await NodeFSP.writeFile(
    NodePath.join(f.home, "sessions/415.json"),
    JSON.stringify({ cwd: f.cwd, sessionId: NodeCrypto.randomUUID() }),
  );
  expect(await load()).toBeUndefined();
});

it("restores a message with an embedded image larger than a history page at its original byte offset", async () => {
  await using f = await setup();
  const file = NodePath.join(
    f.home,
    "projects",
    f.cwd.replace(/[^A-Za-z0-9]/g, "-"),
    NodeCrypto.randomUUID() + ".jsonl",
  );
  await NodeFSP.mkdir(NodePath.dirname(file), { recursive: true });
  const line = (type: string, content: unknown) =>
    JSON.stringify({ type, message: { content }, cwd: f.cwd, timestamp: "2026-02-02T20:02:02Z" }) +
    "\n";
  const previous = line("user", "前文");
  const item = await f.upload("复核");
  const prompt = await f.send(item);
  const large = line("user", [
    { type: "image", source: { type: "base64", data: "AAAA".repeat(300_000) } },
    { type: "text", text: prompt },
  ]);
  await NodeFSP.writeFile(
    file,
    previous + large + line("assistant", [{ type: "text", text: "收到" }]),
  );
  f.archive.pin(target, file, await NodeFSP.stat(file));
  const index = new NativeChatIndex();
  const archive = f.launch().archive!;
  const page = await index.read(
    {
      home: f.home,
      cwd: f.cwd,
      agent: "claude",
      target,
      finished: true,
      turn: 0,
      pid: undefined,
      archive,
    },
    { screen: false, before: Buffer.byteLength(previous + large) },
    new AbortController().signal,
  );
  expect(page?.messages?.at(-1)).toMatchObject({
    role: "user",
    text: "核对  一下",
    offset: Buffer.byteLength(previous),
    attachments: [{ name: item.name }],
  });
  expect(page?.before).toBeNull();
});

it("rechecks the project, its directory and the selected desktop instance on each operation", async () => {
  await using test = await setup();
  const project = {
    projectId: ProjectId.make("one"),
    workspaceRoot: test.cwd,
    archivedAt: null,
    deletedAt: null,
  };
  const env = {
    HC_SOCKET: NodePath.join(test.root, "core.sock"),
    TIANSHU_HERDR_OWNER: "fixture",
    TIANSHU_HERDR_HISTORY_DIR: test.history,
    TIANSHU_HERDR_CLAUDE: "/opt/claude",
    TIANSHU_HERDR_CLAUDE_HOME: test.home,
  };
  const host = () => new DesktopProjects(env, test.attachmentsDir, test.home);
  const live = host();
  const first = await live.resolve(project);
  if (!first) throw new Error("Expected resolved project launch.");
  const lease = launchChoices(first).projectBinding!;
  const id = NodeCrypto.randomUUID();
  first.archive!.started(id, "claude", target, null);
  expect(await live.resolve(project, lease)).toBe(first);
  const second = { ...project, projectId: ProjectId.make("two") };
  expect((await live.resolve(second))!.archive!.find(target)).toBeUndefined();
  await expect(live.resolve(second, lease)).rejects.toMatchObject({ reason: "unavailable" });
  for (const invalid of [
    { archivedAt: "archived" },
    { deletedAt: "deleted" },
    { workspaceRoot: test.home },
    { workspaceRoot: test.root },
    { workspaceRoot: "." },
  ]) {
    await expect(live.resolve({ ...project, ...invalid }, lease)).rejects.toMatchObject({
      reason: "unavailable",
    });
  }
  const after = host();
  await expect(after.resolve(project, lease)).rejects.toMatchObject({ reason: "unavailable" });
  expect((await after.resolve(project))!.archive!.find(target)?.id).toBe(id);
  await NodeFSP.rename(test.cwd, test.cwd + "-old");
  await NodeFSP.mkdir(test.cwd);
  await expect(live.resolve(project, lease)).rejects.toMatchObject({ reason: "unavailable" });
  expect((await live.resolve(project))!.archive!.find(target)).toBeUndefined();
});

it("rejects shared or linked host settings and handles missing core cleanly", async () => {
  await using test = await setup();
  const { uid } = await NodeFSP.stat(test.root);
  const run = () =>
    startDesktopCore({
      stateDir: test.root,
      attachments: test.attachmentsDir,
      home: test.home,
      platform: NodePath.sep === "\\" ? "win32" : "darwin",
      uid,
      user: "fixture",
      env: { PATH: "" },
    });
  await expect(run()).resolves.toBeUndefined();
  const root = NodePath.join(test.root, "herdr");
  const file = NodePath.join(root, "desktop.json");
  await NodeFSP.mkdir(root, { mode: 0o700, recursive: true });
  await NodeFSP.writeFile(file, "{}", { mode: 0o600 });
  await NodeFSP.chmod(file, 0o644);
  await expect(run()).rejects.toMatchObject({ reason: "unavailable" });
  const source = NodePath.join(test.root, "external");
  await NodeFSP.rename(file, source);
  await NodeFSP.chmod(source, 0o600);
  await NodeFSP.symlink(source, file);
  await expect(run()).rejects.toMatchObject({ reason: "unavailable" });
});

it("migrates legacy v1 catalogs into v2 without deleting v1 and supports multi-agent log ids", async () => {
  await using f = await setup();
  const legacyScope = NodeCrypto.createHash("sha256")
    .update(
      JSON.stringify([target.coreId, "test", "studio", f.cwd, [["claude", f.home, "/opt/claude"]]]),
    )
    .digest("hex");
  const legacyDir = NodePath.join(f.history, "v1-" + legacyScope);
  const legacyId = NodeCrypto.randomUUID();
  await NodeFSP.mkdir(legacyDir, { recursive: true, mode: 0o700 });
  await NodeFSP.chmod(legacyDir, 0o700);
  await NodeFSP.writeFile(
    NodePath.join(legacyDir, legacyId + ".json"),
    JSON.stringify({
      id: legacyId,
      agent: "claude",
      parent: null,
      origin: { coreId: target.coreId, address: "t9", createdAt: 10 },
      latest: { coreId: target.coreId, address: "t9", createdAt: 10 },
      ended: false,
      title: "Legacy chat",
    }),
    { mode: 0o600 },
  );
  // Reset history by constructing a fresh archive against the same directory (now with extra agent).
  const fresh = nativeLaunch(
    {
      HC_SOCKET: NodePath.join(f.root, "hc.sock"),
      TIANSHU_HERDR_WORKSPACE: f.cwd,
      TIANSHU_HERDR_OWNER: "test",
      TIANSHU_HERDR_HISTORY_DIR: f.history,
      TIANSHU_HERDR_CHAT_PROJECT_ID: "studio",
      TIANSHU_HERDR_CLAUDE: "/opt/claude",
      TIANSHU_HERDR_CLAUDE_HOME: f.home,
      TIANSHU_HERDR_GROK: "/opt/grok",
      TIANSHU_HERDR_GROK_HOME: f.home,
      TIANSHU_HERDR_AGY: "/opt/agy",
      TIANSHU_HERDR_AGY_HOME: f.home,
      TIANSHU_HERDR_PI: "/opt/pi",
      TIANSHU_HERDR_PI_HOME: f.home,
      TIANSHU_HERDR_OPENCODE: "/opt/opencode",
      TIANSHU_HERDR_OPENCODE_HOME: f.home,
    },
    f.attachmentsDir,
  )!.archive!;
  // Migrate happens when v2 doesn't exist yet; remove existing v2 folder first to test cold migration.
  const entries = await NodeFSP.readdir(f.history);
  for (const name of entries) {
    if (name.startsWith("v2-")) {
      await NodeFSP.rm(NodePath.join(f.history, name), { recursive: true, force: true });
    }
  }
  const migrated = nativeLaunch(
    {
      HC_SOCKET: NodePath.join(f.root, "hc.sock"),
      TIANSHU_HERDR_WORKSPACE: f.cwd,
      TIANSHU_HERDR_OWNER: "test",
      TIANSHU_HERDR_HISTORY_DIR: f.history,
      TIANSHU_HERDR_CHAT_PROJECT_ID: "studio",
      TIANSHU_HERDR_CLAUDE: "/opt/claude",
      TIANSHU_HERDR_CLAUDE_HOME: f.home,
      TIANSHU_HERDR_GROK: "/opt/grok",
      TIANSHU_HERDR_GROK_HOME: f.home,
      TIANSHU_HERDR_AGY: "/opt/agy",
      TIANSHU_HERDR_AGY_HOME: f.home,
      TIANSHU_HERDR_PI: "/opt/pi",
      TIANSHU_HERDR_PI_HOME: f.home,
      TIANSHU_HERDR_OPENCODE: "/opt/opencode",
      TIANSHU_HERDR_OPENCODE_HOME: f.home,
    },
    f.attachmentsDir,
  )!.archive!;
  expect(migrated.all(target.coreId).get(legacyId)?.title).toBe("Legacy chat");
  expect((await NodeFSP.readdir(legacyDir)).includes(legacyId + ".json")).toBe(true);

  const agyUuid = NodeCrypto.randomUUID();
  const agyLog = NodePath.join(
    f.home,
    "brain",
    agyUuid,
    ".system_generated",
    "logs",
    "transcript.jsonl",
  );
  await NodeFSP.mkdir(NodePath.dirname(agyLog), { recursive: true });
  await NodeFSP.writeFile(agyLog, "{}\n");
  const agyRow = fresh.started(NodeCrypto.randomUUID(), "agy", { ...target, address: "t10" }, null);
  expect(fresh.pin(agyRow.latest, agyLog, await NodeFSP.stat(agyLog))?.log?.id).toBe(agyUuid);

  const grokLog = NodePath.join(
    f.home,
    "sessions",
    encodeURIComponent(f.cwd),
    "grok-sess-1",
    "chat_history.jsonl",
  );
  await NodeFSP.mkdir(NodePath.dirname(grokLog), { recursive: true });
  await NodeFSP.writeFile(grokLog, "{}\n");
  const grokRow = fresh.started(
    NodeCrypto.randomUUID(),
    "grok",
    { ...target, address: "t11" },
    null,
  );
  expect(fresh.pin(grokRow.latest, grokLog, await NodeFSP.stat(grokLog))?.log?.id).toBe(
    "grok-sess-1",
  );

  const piLog = NodePath.join(
    f.home,
    "agent",
    "sessions",
    `--${f.cwd.replace(/^[/\\]/, "").replace(/[/\\:]/g, "-")}--`,
    "2026-12-30T10-00-00-000Z_pi-sess-1.jsonl",
  );
  await NodeFSP.mkdir(NodePath.dirname(piLog), { recursive: true });
  await NodeFSP.writeFile(piLog, "{}\n");
  const piRow = fresh.started(NodeCrypto.randomUUID(), "pi", { ...target, address: "t12" }, null);
  expect(fresh.pin(piRow.latest, piLog, await NodeFSP.stat(piLog))?.log?.id).toBe("pi-sess-1");

  const ocDb = NodePath.join(f.home, "opencode.db");
  await NodeFSP.writeFile(ocDb, "sqlite");
  const ocRow = fresh.started(
    NodeCrypto.randomUUID(),
    "opencode",
    { ...target, address: "t13" },
    null,
  );
  const pinnedOc = fresh.pinDb(ocRow.latest, "ses_abc12345");
  expect(pinnedOc?.log).toMatchObject({ id: "ses_abc12345", file: "opencode.db" });
  expect(fresh.check(pinnedOc!)).toBe(ocDb);

  const customOpts = {
    model: "claude-opus-5-6",
    effort: "high" as const,
    permissionMode: "bypass" as const,
  };
  const optedRow = fresh.started(
    NodeCrypto.randomUUID(),
    "claude",
    { ...target, address: "t14" },
    null,
    customOpts,
  );
  expect(f.launch().archive!.find(optedRow.latest)?.options).toEqual(customOpts);
  const resumed = f
    .launch()
    .archive!.started(optedRow.id, "claude", { ...target, address: "t15" }, null);
  expect(resumed.options).toEqual(customOpts);
});
