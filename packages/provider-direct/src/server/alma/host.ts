// @effect-diagnostics nodeBuiltinImport:off globalTimers:off -- Reuses a running Alma server or owns one headless local alma-server instance.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeTimersPromises from "node:timers/promises";
import { fetch } from "undici";
import { DirectError, fields, string } from "../value.ts";

export interface AlmaOptions {
  readonly home: string;
  readonly platform: NodeJS.Platform;
  readonly env: NodeJS.ProcessEnv;
  readonly config: {
    readonly url?: string | undefined;
    readonly binaryPath?: string | undefined;
  };
}

export interface AlmaPeer {
  readonly origin: string;
  readonly version?: string | undefined;
}

const DEFAULT_ORIGIN = "http://127.0.0.1:23001";

function isFile(file: string): boolean {
  try {
    return NodeFS.statSync(file).isFile();
  } catch {
    return false;
  }
}

function isDir(dir: string): boolean {
  try {
    return NodeFS.statSync(dir).isDirectory();
  } catch {
    return false;
  }
}

function normalizeOrigin(raw: string): string {
  return raw.trim().replace(/\/+$/u, "");
}

function isLoopbackOrigin(origin: string): boolean {
  try {
    const parsed = new URL(origin);
    return parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost";
  } catch {
    return false;
  }
}

export function resolveAlmaBundle(options: AlmaOptions): string | undefined {
  const explicit = options.config.binaryPath?.trim() || options.env.ALMA_APP_PATH?.trim();
  const candidates = [
    ...(explicit
      ? [explicit, NodePath.join(explicit, "Contents", "Resources", "alma-server")]
      : []),
    ...(options.platform === "darwin"
      ? [
          "/Applications/Alma.app/Contents/Resources/alma-server",
          NodePath.join(
            options.home,
            "Applications",
            "Alma.app",
            "Contents",
            "Resources",
            "alma-server",
          ),
        ]
      : []),
  ];
  for (const dir of candidates) {
    if (
      isDir(dir) &&
      (isFile(NodePath.join(dir, "go", "alma-server")) ||
        (isFile(NodePath.join(dir, "lib", "server.mjs")) &&
          (isFile(NodePath.join(dir, "runtime", "alma-server")) ||
            isFile(NodePath.join(dir, "runtime", "node")))))
    ) {
      return dir;
    }
  }
  return undefined;
}

function defaultDataDir(options: AlmaOptions): string {
  const explicit = options.env.ALMA_DATA_DIR?.trim();
  if (explicit && NodePath.isAbsolute(explicit)) return explicit;
  if (options.platform === "darwin") {
    return NodePath.join(options.home, "Library", "Application Support", "alma");
  }
  if (options.platform === "win32") {
    return NodePath.join(
      options.env.APPDATA || NodePath.join(options.home, "AppData", "Roaming"),
      "alma",
    );
  }
  return NodePath.join(
    options.env.XDG_CONFIG_HOME?.trim() || NodePath.join(options.home, ".config"),
    "alma",
  );
}

async function probeHealth(origin: string, signal?: AbortSignal): Promise<AlmaPeer | undefined> {
  try {
    const response = await fetch(`${origin}/api/health`, {
      signal: signal
        ? AbortSignal.any([signal, AbortSignal.timeout(2000)])
        : AbortSignal.timeout(2000),
    });
    if (!response.ok) {
      await response.body?.cancel();
      return undefined;
    }
    const data = fields(await response.json());
    if (data.status && data.status !== "ok") return undefined;
    return { origin, version: string(data.version) };
  } catch {
    return undefined;
  }
}

export class AlmaHost {
  private readonly options: AlmaOptions;
  private child: NodeChildProcess.ChildProcess | undefined;
  private launch: Promise<AlmaPeer> | undefined;
  private closed = false;

  constructor(options: AlmaOptions) {
    this.options = options;
  }

  private resolveOrigin(): string {
    return normalizeOrigin(
      this.options.config.url?.trim() || this.options.env.ALMA_API_URL?.trim() || DEFAULT_ORIGIN,
    );
  }

  private async boot(origin: string): Promise<AlmaPeer> {
    const bundle = resolveAlmaBundle(this.options);
    if (!bundle) throw new DirectError({ reason: "offline" });
    const parsedUrl = new URL(origin);
    const port = parsedUrl.port || (parsedUrl.protocol === "https:" ? "443" : "23001");
    const dataDir = defaultDataDir(this.options);
    const runtimeAlias = NodePath.join(bundle, "runtime", "alma-server");
    const runtimeNode = NodePath.join(bundle, "runtime", "node");
    const nodeBin = isFile(runtimeAlias) ? runtimeAlias : runtimeNode;
    const serverMjs = NodePath.join(bundle, "lib", "server.mjs");
    const goServer = NodePath.join(bundle, "go", "alma-server");
    const useGo = isFile(goServer) && this.options.env.ALMA_GO_SERVER !== "0";

    const clean: NodeJS.ProcessEnv = { ...this.options.env };
    for (const key of Object.keys(clean)) {
      if (/^(?:ELECTRON_RUN_AS_NODE$|T3CODE_|T3_|TIANSHU_|ANTIGRAVITY_|AGY_)/u.test(key)) {
        delete clean[key];
      }
    }
    clean.ALMA_RESOURCES_PATH = NodePath.join(bundle, "resources");
    clean.ALMA_NATIVE_BUNDLE = "1";
    clean.ALMA_APP_PATH = bundle;
    clean.ALMA_KEYCHAIN_SERVICE = "com.yetone.alma";
    clean.ALMA_TOOL_APPROVAL = this.options.env.ALMA_TOOL_APPROVAL || "auto";
    clean.ALMA_DAEMON = "1";
    clean.ALMA_PORT = port;
    clean.ALMA_DATA_DIR = dataDir;
    clean.PATH = `${NodePath.dirname(nodeBin)}${NodePath.delimiter}${clean.PATH ?? ""}`;
    if (useGo) {
      clean.ALMA_NODE_BIN = nodeBin;
      clean.ALMA_NODE_SERVER = serverMjs;
    }

    const command = useGo ? goServer : nodeBin;
    const args = useGo ? ["serve", "--daemon", "--port", port, "--data-dir", dataDir] : [serverMjs];
    const child = NodeChildProcess.spawn(command, args, {
      env: clean,
      cwd: this.options.home,
      stdio: ["ignore", "ignore", "ignore"],
      windowsHide: true,
    });
    this.child = child;
    child.once("exit", () => {
      if (this.child === child) {
        this.child = undefined;
        this.launch = undefined;
      }
    });
    child.once("error", () => {
      if (this.child === child) {
        this.child = undefined;
        this.launch = undefined;
      }
    });

    const deadline = AbortSignal.timeout(30_000);
    while (!deadline.aborted && this.child === child && !this.closed) {
      const peer = await probeHealth(origin);
      if (peer) return peer;
      await NodeTimersPromises.setTimeout(300);
    }
    if (this.child === child) this.stop();
    throw new DirectError({ reason: "offline" });
  }

  async connect(signal?: AbortSignal): Promise<AlmaPeer> {
    if (this.closed) throw new DirectError({ reason: "offline" });
    const origin = this.resolveOrigin();
    const existing = await probeHealth(origin, signal);
    if (existing) return existing;
    if (!isLoopbackOrigin(origin)) throw new DirectError({ reason: "offline" });
    if (this.closed) throw new DirectError({ reason: "offline" });
    this.launch ??= this.boot(origin).finally(() => {
      if (!this.child) this.launch = undefined;
    });
    return this.launch;
  }

  private stop() {
    const child = this.child;
    this.child = undefined;
    this.launch = undefined;
    if (child?.pid && child.exitCode === null && child.signalCode === null) {
      child.kill("SIGTERM");
    }
  }

  dispose() {
    this.closed = true;
    this.stop();
  }
}
