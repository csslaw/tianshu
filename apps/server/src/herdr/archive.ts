// @effect-diagnostics nodeBuiltinImport:off -- the native catalog needs atomic replacement and inode checks on local CLI files.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as Schema from "effect/Schema";
import {
  ChatFileAttachment,
  ChatImageAttachment,
  HerdrAgent,
  HerdrError,
  HerdrStartOptions,
  HerdrTarget,
  type HerdrChatMessage,
} from "@t3tools/contracts";
import {
  grokProjectOf,
  ompSessionDirName,
  piSessionDirName,
  piSessionFileName,
} from "./almaSessions.ts";
import type { NativeLaunch } from "./native.ts";
import { annotateNativeFiles } from "./nativeFiles.ts";

const uuid = Schema.String.check(Schema.isPattern(/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/));
const isUuid = Schema.is(uuid);
const sessionId = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._-]{3,127}$/));
const isSessionId = Schema.is(sessionId);
const Log = Schema.Struct({
  id: sessionId,
  file: Schema.String.check(Schema.isMaxLength(512)),
  ino: Schema.Int,
  dev: Schema.Int,
});
const Saved = Schema.Struct({
  id: uuid,
  agent: HerdrAgent,
  parent: Schema.NullOr(uuid),
  origin: HerdrTarget,
  latest: HerdrTarget,
  previousAddresses: Schema.optionalKey(Schema.Array(HerdrTarget.fields.address)),
  ended: Schema.Boolean,
  title: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(160))),
  options: Schema.optionalKey(HerdrStartOptions),
  log: Schema.optionalKey(Log),
  files: Schema.optionalKey(
    Schema.Record(Schema.String, Schema.Union([ChatFileAttachment, ChatImageAttachment])),
  ),
});
export type SavedChat = typeof Saved.Type;
const decode = Schema.decodeSync(Schema.fromJsonString(Saved));

export function sameRun(a: HerdrTarget, b: HerdrTarget) {
  return a.coreId === b.coreId && a.address === b.address && a.createdAt === b.createdAt;
}

function privateDirectory(path: string) {
  NodeFS.mkdirSync(path, { recursive: true, mode: 0o700 });
  const stat = NodeFS.lstatSync(path);
  if (!stat.isDirectory() || NodeFS.realpathSync(path) !== path || (stat.mode & 0o077) !== 0)
    throw new HerdrError({ reason: "history" });
}

function sameDir(a: string, b: string) {
  const norm = (value: string) => NodePath.resolve(value).replace(/[/\\]+$/, "") || "/";
  return norm(a) === norm(b);
}

function logId(agent: HerdrAgent, cwd: string, file: string, sessionHome?: string) {
  if (agent === "opencode") {
    return file === "opencode.db" ? "opencode.db" : undefined;
  }
  if (agent === "codex") {
    const id = /^sessions\/\d{4}\/\d{2}\/\d{2}\/rollout-[\w-]+-([\da-f-]{36})\.jsonl$/.exec(
      file,
    )?.[1];
    return isUuid(id) ? id : undefined;
  }
  if (agent === "claude") {
    const id = NodePath.basename(file, ".jsonl");
    if (!isUuid(id)) return;
    if (file !== NodePath.join("projects", cwd.replace(/[^A-Za-z0-9]/g, "-"), id + ".jsonl"))
      return;
    return id;
  }
  if (agent === "agy") {
    const id =
      /^brain\/([a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})\/\.system_generated\/logs\/transcript\.jsonl$/.exec(
        file,
      )?.[1];
    return isUuid(id) ? id : undefined;
  }
  if (agent === "grok") {
    const posix = file.split(NodePath.sep).join("/");
    const old = /^sessions\/([^/]+)\/([A-Za-z0-9._-]+)\/chat_history\.jsonl$/.exec(posix);
    if (old?.[1] && old[2] && isSessionId(old[2])) {
      try {
        if (sameDir(decodeURIComponent(old[1]), cwd)) return old[2];
      } catch {
        return;
      }
    }
    const host =
      /^agent-host\/projects\/([^/]+)\/agent-transcripts\/([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+)\.jsonl$/.exec(
        posix,
      );
    if (host?.[1] && host[2] && host[2] === host[3] && isSessionId(host[2])) {
      if (grokProjectOf(host[1], cwd)) return host[2];
    }
    return;
  }
  if (agent === "pi" || agent === "omp") {
    const posix = file.split(NodePath.sep).join("/");
    const match = /^agent\/sessions\/([^/]+)\/([^/]+\.jsonl)$/.exec(posix);
    if (!match?.[1] || !match[2]) return;
    const parsed = piSessionFileName(match[2]);
    if (!parsed || !isSessionId(parsed.id)) return;
    if (agent === "pi") {
      return match[1] === piSessionDirName(cwd) ? parsed.id : undefined;
    }
    const userHome = sessionHome ? NodePath.dirname(sessionHome) : NodeOS.homedir();
    const real = (value: string) => {
      try {
        return NodeFS.realpathSync(value);
      } catch {
        return NodePath.resolve(value);
      }
    };
    const expected = ompSessionDirName(real(cwd), real(userHome), real(NodeOS.tmpdir()));
    return match[1] === expected || match[1] === piSessionDirName(cwd) ? parsed.id : undefined;
  }
  return undefined;
}

// A catalog belongs to one host account, workspace and Core. Neither the CLI home nor a session id comes from an RPC.
export class NativeArchive {
  private readonly catalogs = new Map<string, Map<string, SavedChat>>();
  private readonly busy = new Set<string>();
  private readonly root: string;
  private readonly launch: NativeLaunch;
  readonly attachmentsDir: string | undefined;

  constructor(root: string, launch: NativeLaunch, attachmentsDir?: string) {
    this.root = root;
    this.launch = launch;
    this.attachmentsDir = attachmentsDir;
  }

  private folder(coreId: string) {
    const { owner, chatProjectId, cwd } = this.launch;
    const scope = NodeCrypto.createHash("sha256")
      .update(JSON.stringify([coreId, owner, chatProjectId, cwd]))
      .digest("hex");
    return NodePath.join(this.root, "v2-" + scope);
  }

  private legacyFolder(coreId: string) {
    const { owner, chatProjectId, cwd, agents } = this.launch;
    const legacy = agents.filter((a) => a.agent === "claude" || a.agent === "codex");
    if (!legacy.length) return undefined;
    const scope = NodeCrypto.createHash("sha256")
      .update(
        JSON.stringify([
          coreId,
          owner,
          chatProjectId,
          cwd,
          legacy.map((a) => [a.agent, a.sessionHome, a.argv[0]]),
        ]),
      )
      .digest("hex");
    return NodePath.join(this.root, "v1-" + scope);
  }

  private migrateLegacy(dir: string, coreId: string) {
    const legacyDir = this.legacyFolder(coreId);
    if (!legacyDir || !NodeFS.existsSync(legacyDir)) return;
    try {
      const legacyStat = NodeFS.lstatSync(legacyDir);
      if (
        !legacyStat.isDirectory() ||
        NodeFS.realpathSync(legacyDir) !== legacyDir ||
        (legacyStat.mode & 0o077) !== 0
      )
        return;
      for (const name of NodeFS.readdirSync(legacyDir)) {
        if (!name.endsWith(".json") || !isUuid(name.slice(0, -5))) continue;
        const src = NodePath.join(legacyDir, name);
        const dest = NodePath.join(dir, name);
        if (NodeFS.existsSync(dest)) continue;
        const stat = NodeFS.lstatSync(src);
        if (!stat.isFile() || stat.size > 8 * 1024 * 1024 || (stat.mode & 0o077) !== 0) continue;
        NodeFS.copyFileSync(src, dest, NodeFS.constants.COPYFILE_EXCL);
        NodeFS.chmodSync(dest, 0o600);
      }
    } catch {
      // Leave legacy history untouched if migration fails.
    }
  }

  allExisting(coreId: string): Map<string, SavedChat> {
    const cached = this.catalogs.get(coreId);
    if (cached) return cached;
    const dir = this.folder(coreId);
    const legacyDir = this.legacyFolder(coreId);
    if (!NodeFS.existsSync(dir) && (!legacyDir || !NodeFS.existsSync(legacyDir))) {
      return new Map();
    }
    return this.all(coreId);
  }

  all(coreId: string) {
    const cached = this.catalogs.get(coreId);
    if (cached) return cached;
    const dir = this.folder(coreId);
    try {
      privateDirectory(this.root);
      const existed = NodeFS.existsSync(dir);
      privateDirectory(dir);
      if (!existed) this.migrateLegacy(dir, coreId);
      const rows = new Map<string, SavedChat>();
      for (const name of NodeFS.readdirSync(dir)) {
        if (!name.endsWith(".json") || !isUuid(name.slice(0, -5))) continue;
        const file = NodePath.join(dir, name);
        try {
          const stat = NodeFS.lstatSync(file);
          if (!stat.isFile() || stat.size > 8 * 1024 * 1024 || (stat.mode & 0o077) !== 0) continue;
          const row = decode(NodeFS.readFileSync(file, "utf8"));
          if (
            row.id + ".json" === name &&
            row.origin.coreId === coreId &&
            row.latest.coreId === coreId
          )
            rows.set(row.id, row);
        } catch {
          // Keep a damaged record untouched. It must not block unrelated histories.
        }
      }
      const ordered = new Map(
        Array.from(rows).sort((a, b) => a[1].origin.createdAt - b[1].origin.createdAt),
      );
      this.catalogs.set(coreId, ordered);
      return ordered;
    } catch {
      throw new HerdrError({ reason: "history" });
    }
  }

  find(target: HerdrTarget) {
    for (const row of this.all(target.coreId).values()) if (sameRun(row.latest, target)) return row;
    return undefined;
  }

  private save(row: SavedChat) {
    const rows = this.all(row.origin.coreId);
    const dir = this.folder(row.origin.coreId);
    const temporary = NodePath.join(dir, NodeCrypto.randomUUID() + ".tmp");
    try {
      const data = JSON.stringify(row);
      if (Buffer.byteLength(data) > 8 * 1024 * 1024 || NodeFS.realpathSync(dir) !== dir)
        throw new HerdrError({ reason: "history" });
      NodeFS.writeFileSync(temporary, data, { mode: 0o600, flag: "wx", flush: true });
      NodeFS.renameSync(temporary, NodePath.join(dir, row.id + ".json"));
      rows.set(row.id, row);
      return row;
    } catch {
      throw new HerdrError({ reason: "history" });
    }
  }

  started(
    id: string,
    agent: HerdrAgent,
    target: HerdrTarget,
    parent: string | null,
    options?: HerdrStartOptions,
  ) {
    const previous = this.all(target.coreId).get(id);
    const resolvedOptions = options ?? previous?.options;
    return this.save({
      ...previous,
      id,
      agent,
      parent,
      origin: previous?.origin ?? target,
      latest: target,
      ...(resolvedOptions ? { options: resolvedOptions } : {}),
      ...(previous && !sameRun(previous.latest, target)
        ? { previousAddresses: [...(previous.previousAddresses ?? []), previous.latest.address] }
        : {}),
      ended: false,
    });
  }

  update(target: HerdrTarget, changes: Pick<Partial<SavedChat>, "ended" | "files" | "title">) {
    const row = this.find(target);
    if (!row) throw new HerdrError({ reason: "unavailable" });
    return this.save({ ...row, ...changes });
  }

  pin(target: HerdrTarget, path: string, stat: NodeFS.Stats) {
    const row = this.find(target);
    const home = this.launch.agents.find((a) => a.agent === row?.agent)?.sessionHome;
    if (!row || !home || !stat.isFile()) return;
    const file = NodePath.relative(home, path);
    const id = logId(row.agent, this.launch.cwd, file, home);
    if (
      !id ||
      (row.log && (row.log.file !== file || row.log.ino !== stat.ino || row.log.dev !== stat.dev))
    )
      throw new HerdrError({ reason: "history" });
    if (row.log) return row;
    return this.save({ ...row, log: { id, file, ino: stat.ino, dev: stat.dev } });
  }

  pinDb(target: HerdrTarget, id: string) {
    const row = this.find(target);
    const home = this.launch.agents.find((a) => a.agent === row?.agent)?.sessionHome;
    if (!row || row.agent !== "opencode" || !home || !isSessionId(id)) return;
    if (row.log && (row.log.file !== "opencode.db" || row.log.id !== id))
      throw new HerdrError({ reason: "history" });
    if (row.log) return row;
    return this.save({ ...row, log: { id, file: "opencode.db", ino: 0, dev: 0 } });
  }

  path(row: SavedChat) {
    const log = row.log;
    const home = this.launch.agents.find((a) => a.agent === row.agent)?.sessionHome;
    if (!log || !home) return;
    if (row.agent === "opencode") {
      return log.file === "opencode.db" && isSessionId(log.id)
        ? NodePath.join(home, "opencode.db")
        : undefined;
    }
    if (logId(row.agent, this.launch.cwd, log.file, home) !== log.id) return;
    return NodePath.join(home, log.file);
  }

  check(row: SavedChat) {
    const path = this.path(row);
    const stat = path && NodeFS.lstatSync(path, { throwIfNoEntry: false });
    if (!path || !stat || !stat.isFile() || stat.size === 0 || NodeFS.realpathSync(path) !== path)
      throw new HerdrError({ reason: "history" });
    if (row.agent !== "opencode" && (stat.ino !== row.log?.ino || stat.dev !== row.log.dev))
      throw new HerdrError({ reason: "history" });
    return path;
  }

  // Parents start first. Explicitly ended siblings stay closed until selected.
  family(row: SavedChat, active: ReadonlySet<string> = new Set()) {
    const all = this.all(row.origin.coreId);
    let root = row;
    const needed = new Set([row.id]);
    while (root.parent) {
      const parent = all.get(root.parent);
      if (!parent || needed.has(parent.id)) throw new HerdrError({ reason: "history" });
      root = parent;
      needed.add(root.id);
    }
    const children = new Map<string, SavedChat[]>();
    for (const child of all.values()) {
      if (!child.parent || (!needed.has(child.id) && (child.ended || !child.log))) continue;
      const group = children.get(child.parent) ?? [];
      group.push(child);
      children.set(child.parent, group);
    }
    if (!active.has(root.latest.address)) this.check(root);
    const ordered = [root];
    for (const node of ordered) {
      for (const child of children.get(node.id) ?? []) {
        try {
          if (!active.has(child.latest.address)) this.check(child);
          ordered.push(child);
        } catch {
          if (needed.has(child.id)) throw new HerdrError({ reason: "history" });
        }
      }
    }
    return ordered;
  }

  async lock<A>(family: readonly SavedChat[], op: () => Promise<A>) {
    const key = family[0]!.id;
    if (this.busy.has(key)) throw new HerdrError({ reason: "busy" });
    this.busy.add(key);
    try {
      return await op();
    } finally {
      this.busy.delete(key);
    }
  }

  label(target: HerdrTarget, text: string) {
    const row = this.find(target);
    const title = Array.from(text.trim().split(/[\n。！？]/u, 1)[0] ?? "")
      .slice(0, 48)
      .join("");
    if (row && !row.title && title) this.update(target, { title });
  }

  annotate(target: HerdrTarget, messages: readonly HerdrChatMessage[]) {
    const saved = this.find(target);
    if (!saved) return messages;
    const files = saved.files;
    return files ? messages.map((message) => annotateNativeFiles(message, files)) : messages;
  }
}
