// @effect-diagnostics nodeBuiltinImport:off -- standalone compatibility check against an installed hc.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";
import * as NodeUtil from "node:util";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import { observeCore } from "../src/herdr/core.ts";

const { values } = NodeUtil.parseArgs({ options: { binary: { type: "string" } } });
const binary = values.binary ? NodePath.resolve(values.binary) : "hc";
const platform = Effect.runSync(Effect.service(HostProcess.Platform));
const executable = Effect.runSync(Effect.service(HostProcess.ExecutablePath));
const host = Effect.runSync(Effect.service(HostProcess.Environment));
const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "hc-"));
const session = NodePath.basename(root);
const socket =
  platform === "win32" ? `\\\\.\\pipe\\tianshu-${session}` : NodePath.join(root, "hc.sock");
// Leave all user settings, real Core endpoints and credentials out of the subprocess environment.
const env = {
  PATH: host.PATH,
  SystemRoot: host.SystemRoot,
  HOME: root,
  USERPROFILE: root,
  XDG_RUNTIME_DIR: root,
  XDG_CONFIG_HOME: root,
  XDG_STATE_HOME: root,
  HC_SESSION: session,
  HC_SOCKET: socket,
};
function hc(...args: string[]) {
  NodeChildProcess.execFileSync(binary, args, {
    cwd: root,
    env,
    timeout: 30_000,
    stdio: ["ignore", "ignore", "inherit"],
  });
}
try {
  hc("server", "start");
  try {
    const marker = "tianshu-herdr-ok";
    hc("run", "--name", "observation", "--", executable, "-e", `console.log("${marker}")`);
    const list = await observeCore(
      socket,
      { includeFinished: true, target: null },
      AbortSignal.timeout(4000),
    );
    const row = list.terminals.find((t) => t.title === "observation");
    if (list.terminals.length !== 1 || !row || row.exitCode !== 0 || list.output !== null)
      throw new Error("Unexpected result from terminal.list in the isolated session.");
    const target = { coreId: list.coreId, address: row.address, createdAt: row.createdAt };
    const read = await observeCore(
      socket,
      { includeFinished: true, target },
      AbortSignal.timeout(4000),
    );
    if (read.output?.text.trim() !== marker)
      throw new Error("Unexpected result from terminal.read in the isolated session.");
    NodeProcess.stdout.write(
      `Herdr Core ${list.version} passed hello, terminal.list and terminal.read.\n`,
    );
  } finally {
    hc("server", "stop");
  }
} finally {
  NodeFS.rmSync(root, { recursive: true, force: true });
}
