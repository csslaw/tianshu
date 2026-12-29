// @effect-diagnostics nodeBuiltinImport:off -- hc owns its daemon and must run outside the packaged Electron ASAR.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import { HerdrError, type ProjectId, type ServerSettings } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { nativeLaunch, type NativeLaunch } from "./native.ts";

const execFile = NodeUtil.promisify(NodeChildProcess.execFile);
const absolute = Schema.String.check(
  Schema.makeFilter((s) => NodePath.isAbsolute(s) && !s.includes("\0")),
);
const modelPattern = Schema.String.check(Schema.isPattern(/^[\w][\w./:[\]-]{0,100}$/));
const agent = Schema.Struct({
  program: absolute,
  sessions: absolute,
  model: Schema.optionalKey(modelPattern),
  routedModel: Schema.optionalKey(modelPattern),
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

export interface DesktopCoreOptions {
  readonly stateDir: string;
  readonly attachments: string;
  readonly home: string;
  readonly platform: NodeJS.Platform;
  readonly uid?: number | undefined;
  readonly user?: string | undefined;
  readonly env?: NodeJS.ProcessEnv | undefined;
  readonly settings?: (() => ServerSettings | undefined) | undefined;
}

interface AgentSpec {
  readonly program: string;
  readonly sessions: string;
  readonly model?: string | undefined;
  readonly routedModel?: string | undefined;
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
    if (!launch?.archive) return undefined;
    const scoped = {
      ...launch,
      project: { binding: NodeCrypto.randomUUID(), root: workspaceRoot },
    };
    this.cache.set(projectId, { identity, launch: scoped });
    return scoped;
  }
}

function checkPrivate(path: string, uid: number | undefined, directory: boolean, isWin: boolean) {
  const info = NodeFS.lstatSync(path);
  if (isWin) {
    if (directory ? !info.isDirectory() : !info.isFile() || info.size > 16384) unavailable();
    return;
  }
  if (
    (uid !== undefined && info.uid !== uid) ||
    info.mode & 0o077 ||
    NodeFS.realpathSync(path) !== path ||
    (directory ? !info.isDirectory() : !info.isFile() || info.size > 16384 || info.nlink !== 1)
  )
    unavailable();
}

function isExecutable(file: string, isWin: boolean) {
  try {
    NodeFS.accessSync(file, isWin ? NodeFS.constants.F_OK : NodeFS.constants.X_OK);
    return NodeFS.statSync(file).isFile();
  } catch {
    return false;
  }
}

function findOnPath(names: readonly string[], env: NodeJS.ProcessEnv, isWin: boolean) {
  const delimiter = isWin ? ";" : ":";
  const pathVar = env.PATH ?? env.Path ?? "";
  for (const dir of pathVar.split(delimiter)) {
    if (!dir) continue;
    for (const name of names) {
      const candidate = NodePath.join(dir, name);
      if (isExecutable(candidate, isWin)) return candidate;
    }
  }
  return undefined;
}

function resolveCoreBinary(
  configured: string | undefined,
  env: NodeJS.ProcessEnv,
  home: string,
  platform: NodeJS.Platform,
) {
  const isWin = platform === "win32";
  const candidates = [
    ...(configured ? [configured] : []),
    ...(env.TIANSHU_HERDR_CORE_BINARY?.trim() ? [env.TIANSHU_HERDR_CORE_BINARY.trim()] : []),
    NodePath.join(home, ".local", "bin", isWin ? "herdr-core.exe" : "herdr-core"),
    NodePath.join(home, ".local", "bin", isWin ? "hc.exe" : "hc"),
    ...(platform === "darwin" ? ["/opt/homebrew/bin/hc", "/usr/local/bin/hc"] : []),
  ];
  for (const candidate of candidates) {
    if (NodePath.isAbsolute(candidate) && isExecutable(candidate, isWin)) return candidate;
  }
  return findOnPath(isWin ? ["herdr-core.exe", "hc.exe"] : ["herdr-core", "hc"], env, isWin);
}

export function resolveDesktopSocket(
  root: string,
  owner: string,
  platform: NodeJS.Platform,
): { readonly socket: string; readonly runtimeDir: string } {
  if (platform === "win32") {
    const hash = NodeCrypto.createHash("sha256").update(owner).digest("hex").slice(0, 12);
    return {
      socket: `\\\\.\\pipe\\herdr-core-tianshu-${hash}.sock`,
      runtimeDir: root,
    };
  }
  const preferred = NodePath.join(root, "core.sock");
  // Unix domain socket sun_path limit includes the NUL terminator.
  const limit = platform === "linux" ? 108 : 104;
  if (Buffer.byteLength(preferred) < limit) {
    return { socket: preferred, runtimeDir: root };
  }
  const shortId = NodeCrypto.createHash("sha256").update(root).digest("hex").slice(0, 16);
  const shortDir = NodePath.join(NodeOS.tmpdir(), `ts-hc-${shortId}`);
  return { socket: NodePath.join(shortDir, "core.sock"), runtimeDir: shortDir };
}

function readOrCreateOwner(root: string, uid: number | undefined, isWin: boolean) {
  const ownerFile = NodePath.join(root, "owner");
  if (NodeFS.existsSync(ownerFile)) {
    checkPrivate(ownerFile, uid, false, isWin);
    const saved = NodeFS.readFileSync(ownerFile, "utf8").trim();
    if (/^[a-zA-Z0-9_-]{12,64}$/.test(saved)) return saved;
  }
  const owner = NodeCrypto.randomUUID();
  const tmp = `${ownerFile}.${process.pid}.tmp`;
  NodeFS.writeFileSync(tmp, owner + "\n", { mode: 0o600, flag: "w" });
  NodeFS.renameSync(tmp, ownerFile);
  return owner;
}

function readConfigString(config: unknown, key: string) {
  if (!config || typeof config !== "object" || !(key in config)) return undefined;
  const value = (config as Record<string, unknown>)[key];
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function isInstanceEnabled(config: unknown, flag: boolean | undefined) {
  if (flag === false) return false;
  if (config && typeof config === "object" && "enabled" in config) {
    return (config as Record<string, unknown>).enabled !== false;
  }
  return true;
}

export function discoverNativeAgents(
  home: string,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  settings?: ServerSettings,
): { claude?: AgentSpec; codex?: AgentSpec } {
  const isWin = platform === "win32";
  const result: { claude?: AgentSpec; codex?: AgentSpec } = {};
  const instances = Object.values(settings?.providerInstances ?? {});

  const claudeInstance = instances.find(
    (item) => item.driver === "claudeAgent" && isInstanceEnabled(item.config, item.enabled),
  );
  const claudeConfigured = readConfigString(claudeInstance?.config, "binaryPath");
  const claudeProgram =
    [
      ...(claudeConfigured ? [claudeConfigured] : []),
      NodePath.join(home, ".local", "bin", isWin ? "claude-magpie.exe" : "claude-magpie"),
      NodePath.join(home, ".local", "bin", isWin ? "claude.exe" : "claude"),
    ].find((candidate) => NodePath.isAbsolute(candidate) && isExecutable(candidate, isWin)) ??
    findOnPath(
      isWin ? ["claude-magpie.exe", "claude.exe"] : ["claude-magpie", "claude"],
      env,
      isWin,
    );
  if (claudeProgram) {
    const configuredHome = readConfigString(claudeInstance?.config, "homePath");
    const base = NodePath.basename(claudeProgram).toLowerCase();
    const sessions =
      configuredHome && NodePath.isAbsolute(configuredHome)
        ? configuredHome
        : NodePath.join(home, base.startsWith("claude-magpie") ? ".claude-magpie" : ".claude");
    result.claude = { program: claudeProgram, sessions };
  }

  const codexInstance = instances.find(
    (item) => item.driver === "codex" && isInstanceEnabled(item.config, item.enabled),
  );
  const codexConfigured = readConfigString(codexInstance?.config, "binaryPath");
  const codexProgram =
    [
      ...(codexConfigured ? [codexConfigured] : []),
      NodePath.join(home, ".local", "bin", isWin ? "codex.exe" : "codex"),
    ].find((candidate) => NodePath.isAbsolute(candidate) && isExecutable(candidate, isWin)) ??
    findOnPath(isWin ? ["codex.exe"] : ["codex"], env, isWin);
  if (codexProgram) {
    const configuredHome =
      readConfigString(codexInstance?.config, "homePath") ?? env.CODEX_HOME?.trim();
    const sessions =
      configuredHome && NodePath.isAbsolute(configuredHome)
        ? configuredHome
        : NodePath.join(home, ".codex");
    result.codex = { program: codexProgram, sessions };
  }

  return result;
}

export interface ManagedDesktopCore {
  readonly socket: string;
  readonly projects: DesktopProjects;
  readonly ensureRunning: () => Promise<void>;
  readonly close: () => Promise<void>;
}

export async function startDesktopCore(
  input: DesktopCoreOptions,
): Promise<ManagedDesktopCore | undefined> {
  const { stateDir, attachments, home, platform, uid, user, env: hostEnv = process.env } = input;
  const isWin = platform === "win32";
  const root = NodePath.join(stateDir, "herdr");
  if (!NodeFS.existsSync(root)) {
    NodeFS.mkdirSync(root, { mode: 0o700, recursive: true });
    if (!isWin) NodeFS.chmodSync(root, 0o700);
  }
  checkPrivate(root, uid, true, isWin);

  const file = NodePath.join(root, "desktop.json");
  let explicit: typeof configuration.Type | undefined;
  if (NodeFS.existsSync(file)) {
    checkPrivate(file, uid, false, isWin);
    explicit = decode(NodeFS.readFileSync(file, "utf8"));
  }

  const coreBinary = resolveCoreBinary(explicit?.core, hostEnv, home, platform);
  if (!coreBinary) return undefined;

  const owner = explicit?.owner ?? readOrCreateOwner(root, uid, isWin);
  const { socket, runtimeDir } = resolveDesktopSocket(root, owner, platform);
  if (!isWin && runtimeDir !== root) {
    if (!NodeFS.existsSync(runtimeDir)) {
      NodeFS.mkdirSync(runtimeDir, { mode: 0o700, recursive: true });
      NodeFS.chmodSync(runtimeDir, 0o700);
    }
    checkPrivate(runtimeDir, uid, true, isWin);
  }
  if (!isWin) {
    const socketStat = NodeFS.lstatSync(socket, { throwIfNoEntry: false });
    if (socketStat && (!socketStat.isSocket() || (uid !== undefined && socketStat.uid !== uid))) {
      return unavailable();
    }
  }

  const discovered = discoverNativeAgents(home, hostEnv, platform, input.settings?.());
  const options: NodeJS.ProcessEnv = {
    HC_SOCKET: socket,
    TIANSHU_HERDR_OWNER: owner,
    TIANSHU_HERDR_HISTORY_DIR: NodePath.join(root, "history"),
  };
  for (const name of ["claude", "codex"] as const) {
    const entry: AgentSpec | undefined = explicit?.[name] ?? discovered[name];
    if (!entry || !isExecutable(entry.program, isWin)) continue;
    const prefix = "TIANSHU_HERDR_" + name.toUpperCase();
    options[prefix] = entry.program;
    options[prefix + "_HOME"] = entry.sessions;
    if (entry.model) options[prefix + "_MODEL"] = entry.model;
    if (entry.routedModel) options[prefix + "_ROUTED_MODEL"] = entry.routedModel;
  }

  for (const name of ["state", "config", "data", "cache", "tmp"]) {
    const dir = NodePath.join(root, name);
    NodeFS.mkdirSync(dir, { mode: 0o700, recursive: true });
    checkPrivate(dir, uid, true, isWin);
  }

  const pathJoin = isWin ? ";" : ":";
  const defaultPath = isWin
    ? (hostEnv.PATH ?? hostEnv.Path ?? "")
    : NodePath.join(home, ".local/bin") +
      ":/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin";
  const coreEnv: NodeJS.ProcessEnv = isWin
    ? {
        ...hostEnv,
        XDG_STATE_HOME: NodePath.join(root, "state"),
        XDG_CONFIG_HOME: NodePath.join(root, "config"),
        XDG_DATA_HOME: NodePath.join(root, "data"),
        XDG_CACHE_HOME: NodePath.join(root, "cache"),
        HC_SOCKET: socket,
        HC_SESSION: "tianshu",
      }
    : {
        HOME: home,
        USER: user ?? "",
        LOGNAME: user ?? "",
        SHELL: "/bin/sh",
        LANG: "en_US.UTF-8",
        LC_CTYPE: "UTF-8",
        PATH: defaultPath.split(pathJoin).filter(Boolean).join(pathJoin),
        XDG_RUNTIME_DIR: runtimeDir,
        XDG_STATE_HOME: NodePath.join(root, "state"),
        XDG_CONFIG_HOME: NodePath.join(root, "config"),
        XDG_DATA_HOME: NodePath.join(root, "data"),
        XDG_CACHE_HOME: NodePath.join(root, "cache"),
        TMPDIR: NodePath.join(root, "tmp") + NodePath.sep,
        HC_SOCKET: socket,
        HC_SESSION: "tianshu",
      };

  const run = (command: "start" | "stop") =>
    execFile(coreBinary, ["server", command], {
      env: coreEnv,
      cwd: root,
      timeout: 6000,
      maxBuffer: 65536,
      windowsHide: true,
    });

  let activeStat: NodeFS.Stats | undefined;
  let starting: Promise<void> | undefined;
  const start = async () => {
    await run("start");
    if (!isWin) {
      const active = NodeFS.lstatSync(socket);
      if (!active.isSocket() || (uid !== undefined && active.uid !== uid)) return unavailable();
      activeStat = active;
    }
  };
  await start();

  const ensureRunning = () => {
    starting ??= start().finally(() => {
      starting = undefined;
    });
    return starting;
  };

  return {
    socket,
    projects: new DesktopProjects(options, attachments, home),
    ensureRunning,
    async close() {
      if (isWin) {
        await run("stop").catch(() => undefined);
        return;
      }
      if (!activeStat) return;
      const current = NodeFS.lstatSync(socket, { throwIfNoEntry: false });
      if (current?.isSocket() && current.dev === activeStat.dev && current.ino === activeStat.ino) {
        await run("stop");
      }
    },
  };
}
