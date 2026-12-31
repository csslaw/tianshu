// @effect-diagnostics nodeBuiltinImport:off -- ZCode's app server uses newline-delimited frames on inherited pipes.
import * as NodeChildProcess from "node:child_process";
import * as NodeReadline from "node:readline";
import { resolveElectronNodeExecPath } from "../electronNode.ts";
import { DirectError, fields, string, type Fields } from "../value.ts";

export interface AppServer {
  readonly call: (method: string, params: Fields, signal: AbortSignal) => Promise<Fields>;
  readonly answer: (id: string | number, result: Fields) => void;
  readonly dispose: () => void;
  readonly connected: () => boolean;
}
export interface Request {
  id: string | number;
  method: string;
  params: Fields;
}
interface Outstanding {
  resolve: (value: Fields) => void;
  reject: (reason: DirectError) => void;
}

export function appServer(
  command: string,
  env: NodeJS.ProcessEnv,
  cwd: string,
  receive: (notification: { method: string; params: Fields }) => void,
  interact: (request: Request) => boolean,
  onClose: () => void,
  platform: NodeJS.Platform,
): AppServer {
  const js = /\.[cm]?js$/iu.test(command);
  const proc = NodeChildProcess.spawn(
    js ? resolveElectronNodeExecPath(process.execPath, platform) : command,
    [...(js ? [command] : []), "app-server", "--stdio"],
    {
      env: { ...env, ...(js && process.versions.electron ? { ELECTRON_RUN_AS_NODE: "1" } : {}) },
      cwd,
      stdio: ["pipe", "pipe", "ignore"],
      windowsHide: true,
    },
  );
  const lines = NodeReadline.createInterface({ input: proc.stdout, crlfDelay: Infinity });
  const pending = new Map<number, Outstanding>();
  let closed = false;
  let sequence = 1;
  const dispose = () => {
    if (closed) return;
    closed = true;
    for (const item of pending.values()) item.reject(new DirectError({ reason: "offline" }));
    pending.clear();
    lines.close();
    proc.stdin.end();
    if (proc.pid && proc.exitCode === null && proc.signalCode === null) proc.kill("SIGTERM");
    onClose();
  };
  proc.once("error", dispose);
  proc.once("exit", dispose);
  proc.stdin.on("error", dispose);
  proc.stdout.on("error", dispose);
  const write = (frame: Fields) => {
    if (closed || !proc.stdin.writable) throw new DirectError({ reason: "offline" });
    proc.stdin.write(JSON.stringify(frame) + "\n");
  };
  lines.on("line", (line) => {
    if (closed || !line.trim()) return;
    try {
      if (line.length > 64 * 1024 * 1024) throw new DirectError({ reason: "too-large" });
      const frame = fields(JSON.parse(line));
      const method = string(frame.method);
      const { id } = frame;
      if (method) {
        const params = fields(frame.params);
        if (typeof id === "number" || typeof id === "string") {
          if (!interact({ id, method, params }))
            write({ id, error: { code: -32601, message: "Unsupported client request." } });
        } else receive({ method, params });
      } else if (typeof id === "number") {
        const handler = pending.get(id);
        if (!handler) return;
        if (frame.error) handler.reject(new DirectError({ reason: "request" }));
        else handler.resolve(fields(frame.result));
      }
    } catch {
      dispose();
    }
  });
  return {
    connected: () => !closed,
    dispose,
    answer: (id, result) => write({ id, result }),
    call: (method, params, signal) =>
      new Promise<Fields>((resolve, reject) => {
        signal.throwIfAborted();
        const id = sequence++;
        const clear = () => {
          pending.delete(id);
          deadline.removeEventListener("abort", timeout);
          signal.removeEventListener("abort", abort);
        };
        const abort = () => {
          clear();
          reject(new DirectError({ reason: "interrupted" }));
        };
        const deadline = AbortSignal.timeout(45000);
        const timeout = () => {
          clear();
          reject(
            new DirectError({ reason: method === "session/send" ? "unconfirmed" : "timeout" }),
          );
        };
        deadline.addEventListener("abort", timeout, { once: true });
        signal.addEventListener("abort", abort, { once: true });
        pending.set(id, {
          resolve: (value) => {
            clear();
            resolve(value);
          },
          reject: (error) => {
            clear();
            reject(error);
          },
        });
        try {
          write({ id, method, params });
        } catch (error) {
          clear();
          reject(error);
        }
      }),
  };
}
