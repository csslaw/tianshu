// @effect-diagnostics nodeBuiltinImport:off -- Own only the packaged child process and the local socket it opens.
import * as DateTime from "effect/DateTime";
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeDnsPromises from "node:dns/promises";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeNet from "node:net";
import * as NodePath from "node:path";
import * as NodeTimersPromises from "node:timers/promises";
import type { RemoteWorkbenchRequest, RemoteWorkbenchState } from "@t3tools/contracts";
import { localWorld, type WorldCall } from "./ipc.ts";
import {
  DirectError,
  fields,
  isDirectError,
  rows,
  string,
  strings,
  type Fields,
} from "../value.ts";

interface RuntimeFiles {
  readonly homeDirectory: string;
  readonly resourcesPath: string;
  readonly stateDir: string;
  readonly isPackaged: boolean;
  readonly platform: NodeJS.Platform;
}

function clientRoot(app: RuntimeFiles, paths: typeof NodePath.posix) {
  const dir = paths.join(app.stateDir, "native-workbench");
  if (app.platform === "win32") return dir;
  // Unix socket limits include the entire encoded path, even when the node runs from its own folder.
  const limit = app.platform === "linux" ? 108 : 104;
  const fits = (root: string) => Buffer.byteLength(paths.join(root, "world", "node.sock")) < limit;
  if (fits(dir)) return dir;
  const short = paths.join(app.stateDir, "wb");
  if (fits(short)) return short;
  const id = NodeCrypto.createHash("sha256").update(app.stateDir).digest("hex").slice(0, 24);
  return paths.join(app.homeDirectory, ".tianshu-workbenches", id);
}

export function desktopFiles(app: RuntimeFiles, env: NodeJS.ProcessEnv) {
  const paths = app.platform === "win32" ? NodePath.win32 : NodePath.posix;
  const installed = paths.join(app.homeDirectory, ".fastctx");
  const separate = clientRoot(app, paths);
  const root =
    env.FASTCTX_HOME ||
    (!NodeFS.existsSync(paths.join(separate, "world")) &&
    NodeFS.existsSync(paths.join(installed, "world"))
      ? installed
      : separate);
  if (app.isPackaged) {
    const folder = paths.join(app.resourcesPath, "native-workbench");
    const exe = paths.join(folder, app.platform === "win32" ? "fastctx.exe" : "fastctx");
    return { root, exe, folder };
  }
  const binary = app.platform === "win32" ? "fastctx.exe" : "fastctx";
  const configured = env.TIANSHU_WORKBENCH_BINARY?.trim();
  const candidates = [
    ...(configured ? [configured] : []),
    paths.join(installed, "bin", binary),
    paths.join(app.homeDirectory, ".local", "bin", binary),
  ];
  const exe = candidates.find((candidate) => NodeFS.existsSync(candidate)) ?? candidates[0]!;
  return { root, exe, folder: paths.dirname(exe) };
}

export async function hubAddresses(input: string) {
  const normalized = input.normalize("NFKC").replace(/[。、]/gu, (v) => (v === "。" ? "." : ","));
  const entries = normalized.split(/[,;\s]+/u).filter(Boolean);
  if (!entries.length || entries.length > 8) throw new DirectError({ reason: "account" });
  const results = new Set<string>();
  for (const entry of entries) {
    const host = entry.replace(/^[a-z]+:\/\//iu, "").split("/")[0]!;
    const addr = NodeNet.isIP(host) === 6 ? "[" + host + "]" : host;
    const parsed = /^(?:\[([0-9a-f:]+)\]|([a-z0-9._-]+))(?::(\d{1,5}))?$/iu.exec(addr);
    if (!parsed) throw new DirectError({ reason: "account" });
    const port = Number(parsed[3] ?? 7443);
    if (!port || port > 65535) throw new DirectError({ reason: "account" });
    const hostname = parsed[1] ?? parsed[2]!;
    for (const { address, family } of await NodeDnsPromises.lookup(hostname, { all: true })) {
      results.add((family === 6 ? "[" + address + "]" : address) + ":" + port);
    }
  }
  return [...results];
}

export function accountSummary(world: Fields): RemoteWorkbenchState["accounts"] {
  return rows(fields(world.accounts).hubs).flatMap((h) => {
    const hub = string(h.name);
    if (!hub) return [];
    return strings(h.logins).flatMap((account) => {
      const current = rows(h.accounts).find((a) => a.name === account);
      if (!current || current.locked !== false) return [];
      const machines = rows(h.members).flatMap((m) => {
        const name = string(m.name);
        if (!name || name === world.here || m.online !== true) return [];
        const granted = rows(h.assists).some(
          (a) =>
            a.account === account &&
            a.agent === "claude" &&
            a.machine === name &&
            (a.until == null ||
              Date.parse(String(a.until)) > DateTime.toEpochMillis(DateTime.nowUnsafe())),
        );
        return strings(m.logins).includes(account) || granted ? [name] : [];
      });
      return [{ account, hub, online: fields(h.link).kind === "online", machines }];
    });
  });
}

function nodeEnvironment(root: string, env: NodeJS.ProcessEnv) {
  const child: NodeJS.ProcessEnv = { FASTCTX_HOME: root };
  for (const [key, value] of Object.entries(env)) {
    if (
      /^(?:HOME|USER|LOGNAME|USERNAME|USERPROFILE|HOMEDRIVE|HOMEPATH|SHELL|PATH|PATHEXT|LANG|LC_\w+|TERM|TZ|TMPDIR|TMP|TEMP|SYSTEMROOT|PROGRAMDATA|APPDATA|LOCALAPPDATA|WINDIR|COMSPEC|XDG_\w+|SYSTEMDRIVE|PROGRAMFILES(?:\(X86\))?)$/iu.test(
        key,
      ) &&
      value
    )
      child[key] = value;
  }
  return child;
}

export function desktopController(
  app: RuntimeFiles,
  env: NodeJS.ProcessEnv,
  connection?: WorldCall,
) {
  const { root, exe, folder } = desktopFiles(app, env);
  const call = connection ?? localWorld(root);
  const exists = NodeFS.existsSync(exe);
  const terminal = exists
    ? app.platform === "win32"
      ? ("windows" as const)
      : ("unix" as const)
    : null;
  const defaults = NodeFSP.readFile(NodePath.join(folder, "client.json"), "utf8")
    .then((raw) => string(fields(JSON.parse(raw)).address) ?? "")
    .catch(() => "");
  let process: NodeChildProcess.ChildProcess | undefined;
  let starting: Promise<Fields> | undefined;
  const shutdown = new AbortController();
  const signal = shutdown.signal;
  const launch = async () => {
    try {
      return await call({ call: "world_now" }, signal);
    } catch (error) {
      if (!exists || !isDirectError(error) || error.reason !== "offline") throw error;
    }
    signal.throwIfAborted();
    await NodeFSP.mkdir(root, { recursive: true, mode: 0o700 });
    if (!process) {
      signal.throwIfAborted();
      const child = NodeChildProcess.spawn(exe, ["node", "--dir", root], {
        env: nodeEnvironment(root, env),
        cwd: app.homeDirectory,
        stdio: "ignore",
        windowsHide: true,
      });
      process = child;
      const released = () => {
        if (process === child) process = undefined;
      };
      child.once("error", released);
      child.once("exit", released);
    }
    for (let i = 0; i < 50; i++) {
      await NodeTimersPromises.setTimeout(Math.min(30 * (i + 1), 400), undefined, { signal });
      try {
        return await call({ call: "world_now" }, signal);
      } catch (error) {
        if (!isDirectError(error) || error.reason !== "offline" || (!process && i >= 2))
          throw error;
      }
    }
    throw new DirectError({ reason: "offline" });
  };
  const ensure = () =>
    (starting ??= launch().finally(() => {
      starting = undefined;
    }));
  const request = async (input: RemoteWorkbenchRequest): Promise<RemoteWorkbenchState> => {
    const address = await defaults;
    let accounts: RemoteWorkbenchState["accounts"] = [];
    let status: RemoteWorkbenchState["status"] = exists ? "offline" : "unavailable";
    try {
      accounts = accountSummary(await ensure());
      status = "refused";
      let expectedHub = input.action === "logout" ? input.hub : undefined;
      if (input.action === "login") {
        const account = input.account.trim();
        if (
          !/^[^\s\x00-\x1f]{1,128}$/u.test(account) ||
          !input.password ||
          input.password.length > 4096 ||
          input.address.length > 1024
        )
          throw new DirectError({ reason: "account" });
        const hub = await hubAddresses(input.address.trim() || address);
        const reply = await call(
          { call: "login", hub, account, password: input.password, register: false, name: null },
          signal,
        );
        expectedHub = string(reply.hub);
        if (!expectedHub || reply.reply !== "logged_in" || reply.account !== account)
          throw new DirectError({ reason: "account" });
      } else if (input.action === "logout") {
        if (!accounts.some((a) => a.hub === input.hub && a.account === input.account))
          throw new DirectError({ reason: "account" });
        await call(
          { call: "account", account: input.account, hub: input.hub, change: { change: "logout" } },
          signal,
        );
      }
      if (input.action !== "status") {
        // The login receipt precedes the account projection on a freshly joined node.
        for (let attempt = 0; ; attempt++) {
          accounts = accountSummary(await call({ call: "world_now" }, signal));
          const present = accounts.some(
            (a) =>
              a.account === input.account.trim() &&
              a.hub === expectedHub &&
              (input.action !== "login" || a.online),
          );
          if (present === (input.action === "login")) break;
          if (attempt === 24) throw new DirectError({ reason: "timeout" });
          await NodeTimersPromises.setTimeout(Math.min(100 * 2 ** attempt, 500), undefined, {
            signal,
          });
        }
      }
      status = "ready";
    } catch (error) {
      if (isDirectError(error) && error.reason === "incompatible") status = "incompatible";
    }
    return { status, accounts, address, terminal };
  };
  return {
    request,
    async restore() {
      if (NodeFS.existsSync(NodePath.join(root, "world"))) await ensure().catch(() => undefined);
    },
    close() {
      shutdown.abort();
      const owned = process;
      if (owned?.pid && owned.exitCode === null && owned.signalCode === null) owned.kill("SIGTERM");
    },
  };
}
