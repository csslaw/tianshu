// @effect-diagnostics nodeBuiltinImport:off -- hc owns its daemon and must run outside the packaged Electron ASAR.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import { HerdrError, type ProjectId } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { nativeLaunch, type NativeLaunch } from "./native.ts";

const execFile = NodeUtil.promisify(NodeChildProcess.execFile);
const absolute = Schema.String.check(
  Schema.makeFilter((s) => NodePath.isAbsolute(s) && !s.includes("\0")),
);
const agent = Schema.Struct({
  program: absolute,
  sessions: absolute,
  model: Schema.String.check(Schema.isPattern(/^[\w][\w./:[\]-]{0,100}$/)),
  routedModel: Schema.optionalKey(
    Schema.String.check(Schema.isPattern(/^[\w][\w./:[\]-]{0,100}$/)),
  ),
});
const configuration = Schema.Struct({
  version: Schema.Literal(1),
  owner: Schema.String.check(Schema.isPattern(/^[a-zA-Z0-9_-]{12,64}$/)),
  core: absolute,
  claude: Schema.optionalKey(agent),
  codex: Schema.optionalKey(agent),
});
const decode = Schema.decodeUnknownSync(Schema.fromJsonString(configuration));

function unavailable(): never {
  throw new HerdrError({ reason: "unavailable" });
}

interface Workspace {
  readonly projectId: ProjectId;
  readonly archivedAt: string | null;
  readonly deletedAt: string | null;
  readonly workspaceRoot: string;
}

// Reload the authoritative project row for each RPC. A cached lease must not survive a move or folder replacement.
export class DesktopProjects {
  private readonly cache = new Map<ProjectId, { identity: string; launch: NativeLaunch }>();
  private readonly env: NodeJS.ProcessEnv;
  private readonly attachments: string;
  private readonly home: string;
  constructor(env: NodeJS.ProcessEnv, attachments: string, home: string) {
    this.env = env;
    this.attachments = attachments;
    this.home = home;
  }

  async resolve(row: Workspace, binding?: string) {
    const { projectId, workspaceRoot } = row;
    if (row.archivedAt || row.deletedAt || !NodePath.isAbsolute(workspaceRoot))
      return unavailable();
    const cwd = await NodeFS.promises.realpath(workspaceRoot);
    if (cwd === this.home || cwd === NodePath.parse(cwd).root) return unavailable();
    const stat = await NodeFS.promises.stat(cwd);
    if (!stat.isDirectory()) return unavailable();
    const identity = JSON.stringify([workspaceRoot, cwd, stat.dev, stat.ino]);
    const existing = this.cache.get(projectId);
    if (existing?.identity === identity) {
      if (binding !== undefined && existing.launch.project?.binding !== binding)
        return unavailable();
      return existing.launch;
    }
    if (binding !== undefined) return unavailable();
    const launch = nativeLaunch(
      {
        ...this.env,
        TIANSHU_HERDR_OWNER: this.env.TIANSHU_HERDR_OWNER + "-" + stat.ino,
        TIANSHU_HERDR_CHAT_PROJECT_ID: projectId,
        TIANSHU_HERDR_WORKSPACE: cwd,
      },
      this.attachments,
    );
    if (!launch?.archive) return unavailable();
    const scoped = {
      ...launch,
      project: { binding: NodeCrypto.randomUUID(), root: workspaceRoot },
    };
    this.cache.set(projectId, { identity, launch: scoped });
    return scoped;
  }
}

function checkPrivate(path: string, uid: number, directory: boolean) {
  const info = NodeFS.lstatSync(path);
  if (
    info.uid !== uid ||
    info.mode & 0o077 ||
    NodeFS.realpathSync(path) !== path ||
    (directory ? !info.isDirectory() : !info.isFile() || info.size > 16384 || info.nlink !== 1)
  )
    unavailable();
}

export async function startDesktopCore(
  stateDir: string,
  attachments: string,
  home: string,
  uid: number,
  user: string,
) {
  const root = NodePath.join(stateDir, "herdr");
  const file = NodePath.join(root, "desktop.json");
  if (!NodeFS.existsSync(file)) return;
  checkPrivate(root, uid, true);
  checkPrivate(file, uid, false);
  const config = decode(NodeFS.readFileSync(file, "utf8"));
  const socket = NodePath.join(root, "core.sock");
  const socketStat = NodeFS.lstatSync(socket, { throwIfNoEntry: false });
  if (socketStat && (!socketStat.isSocket() || socketStat.uid !== uid)) return unavailable();
  const options: NodeJS.ProcessEnv = {
    HC_SOCKET: socket,
    TIANSHU_HERDR_OWNER: config.owner,
    TIANSHU_HERDR_HISTORY_DIR: NodePath.join(root, "history"),
  };
  for (const name of ["claude", "codex"] as const) {
    const entry = config[name];
    if (!entry) continue;
    NodeFS.accessSync(entry.program, NodeFS.constants.X_OK);
    const prefix = "TIANSHU_HERDR_" + name.toUpperCase();
    options[prefix] = entry.program;
    options[prefix + "_MODEL"] = entry.model;
    options[prefix + "_HOME"] = entry.sessions;
    if (entry.routedModel) options[prefix + "_ROUTED_MODEL"] = entry.routedModel;
  }
  if (!config.claude && !config.codex) return unavailable();
  for (const name of ["state", "config", "data", "cache", "tmp"]) {
    const dir = NodePath.join(root, name);
    NodeFS.mkdirSync(dir, { mode: 0o700, recursive: true });
    checkPrivate(dir, uid, true);
  }
  const env = {
    HOME: home,
    USER: user,
    LOGNAME: user,
    SHELL: "/bin/sh",
    LANG: "en_US.UTF-8",
    LC_CTYPE: "UTF-8",
    PATH:
      NodePath.join(home, ".local/bin") +
      ":/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin",
    XDG_RUNTIME_DIR: root,
    XDG_STATE_HOME: NodePath.join(root, "state"),
    XDG_CONFIG_HOME: NodePath.join(root, "config"),
    XDG_DATA_HOME: NodePath.join(root, "data"),
    XDG_CACHE_HOME: NodePath.join(root, "cache"),
    TMPDIR: NodePath.join(root, "tmp") + NodePath.sep,
    HC_SOCKET: socket,
    HC_SESSION: "tianshu",
  };
  const run = (command: "start" | "stop") =>
    execFile(config.core, ["server", command], { env, cwd: root, timeout: 6000, maxBuffer: 65536 });
  await run("start");
  const active = NodeFS.lstatSync(socket);
  if (!active.isSocket() || active.uid !== uid) return unavailable();
  return {
    socket,
    projects: new DesktopProjects(options, attachments, home),
    async close() {
      const current = NodeFS.lstatSync(socket, { throwIfNoEntry: false });
      if (current?.isSocket() && current.dev === active.dev && current.ino === active.ino)
        await run("stop");
    },
  };
}
