// @effect-diagnostics nodeBuiltinImport:off -- Reuse the desktop launch when present, otherwise own one loopback DSH web profile per provider.
import { fetch } from "undici";
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import { DirectError } from "../value.ts";

export interface DshOptions {
  home: string;
  env: NodeJS.ProcessEnv;
  config: { binaryPath: string };
}

export function launchInfo(data: string) {
  const hit = [
    ...data.matchAll(
      /(http:\/\/127\.0\.0\.1:\d{1,5})\/\?token=([A-Za-z0-9_-]{8,})(?=[\s&\x1b]|$)/gu,
    ),
  ].at(-1);
  if (!hit?.[1] || !hit[2]) return;
  return { origin: hit[1], token: hit[2] };
}
type Launch = NonNullable<ReturnType<typeof launchInfo>>;
export interface Peer {
  origin: string;
  cookie: string;
}

export function previousState(options: DshOptions) {
  return NodePath.join(options.home, ".local", "state", "dsh-acp");
}

async function authenticate(info: Launch) {
  const { origin, token } = info;
  const response = await fetch(
    origin + "/connect?token=" + encodeURIComponent(token) + "&interactions=answer",
    {
      redirect: "manual",
      signal: AbortSignal.timeout(10000),
    },
  );
  const cookie = response.headers.get("set-cookie")?.split(";")[0];
  await response.body?.cancel();
  if (response.status !== 302 || !cookie) throw new DirectError({ reason: "offline" });
  return { origin, cookie };
}

export class DshHost {
  private readonly options: DshOptions;
  private child: NodeChildProcess.ChildProcess | undefined;
  private launch: Promise<Launch> | undefined;
  private closed = false;
  constructor(options: DshOptions) {
    this.options = options;
  }
  private boot() {
    const { config, env, home } = this.options;
    const program =
      config.binaryPath.trim() ||
      env.DSH_BIN ||
      (env.DSH_APP
        ? NodePath.join(env.DSH_APP, "Contents", "Resources", "runtime", "cli", "bin", "dsh")
        : "dsh");
    const clean: NodeJS.ProcessEnv = { ...env, HOME: home };
    for (const key of Object.keys(clean))
      if (/^(ELECTRON_RUN_AS_NODE$|T3CODE_|T3_|TIANSHU_)/u.test(key)) delete clean[key];
    const child = NodeChildProcess.spawn(
      program,
      ["web", "--host", "127.0.0.1", "--port", "0", "--no-open"],
      {
        env: clean,
        cwd: home,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    this.child = child;
    const ready = Promise.withResolvers<Launch>();
    const deadline = AbortSignal.timeout(90000);
    const failed = () => ready.reject(new DirectError({ reason: "offline" }));
    const exited = () => {
      if (this.child === child) {
        this.child = undefined;
        this.launch = undefined;
      }
      failed();
    };
    child.once("exit", exited);
    child.once("error", exited);
    deadline.addEventListener("abort", failed, { once: true });
    const read = () => {
      let buffer = "";
      return (chunk: Buffer) => {
        buffer = (buffer + chunk.toString()).slice(-16384);
        const info = launchInfo(buffer);
        if (info && buffer.match(/token=[A-Za-z0-9_-]+[\s&\x1b]/u)) ready.resolve(info);
      };
    };
    const stdout = read(),
      stderr = read();
    child.stdout.on("data", stdout);
    child.stderr.on("data", stderr);
    return ready.promise
      .catch((error: unknown) => {
        if (this.child === child) this.stop();
        throw error;
      })
      .finally(() => {
        child.stdout.off("data", stdout);
        child.stderr.off("data", stderr);
        child.stdout.resume();
        child.stderr.resume();
        deadline.removeEventListener("abort", failed);
      });
  }
  async connect(): Promise<Peer> {
    if (this.closed) throw new DirectError({ reason: "offline" });
    const { env, home } = this.options;
    if (!this.launch && (!env.DSH_HOME || env.DSH_HOME === NodePath.join(home, ".dsh"))) {
      const previous = await NodeFSP.readFile(
        NodePath.join(previousState(this.options), "app", "stdout.log"),
        "utf8",
      ).catch(() => "");
      const found = launchInfo(previous);
      if (found) {
        const peer = await authenticate(found).catch(() => undefined);
        if (peer) return peer;
      }
    }
    if (this.closed) throw new DirectError({ reason: "offline" });
    this.launch ??= this.boot();
    return authenticate(await this.launch);
  }
  private stop() {
    const child = this.child;
    this.child = undefined;
    this.launch = undefined;
    if (child?.pid && child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
  }
  dispose() {
    this.closed = true;
    this.stop();
  }
}
