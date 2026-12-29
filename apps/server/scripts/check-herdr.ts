// @effect-diagnostics nodeBuiltinImport:off -- standalone compatibility check against an installed hc.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";
import * as NodeUtil from "node:util";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import type { HerdrControlInput, HerdrTarget } from "@t3tools/contracts";
import { controlCore, observeCore } from "../src/herdr/core.ts";
import { NativeChatIndex } from "../src/herdr/nativeChat.ts";
import type { NativeLaunch } from "../src/herdr/native.ts";

const { values } = NodeUtil.parseArgs({ options: { binary: { type: "string" } } });
const binary = values.binary ? NodePath.resolve(values.binary) : "hc";
const clock = Effect.runSync(Clock.Clock);
const platform = Effect.runSync(Effect.service(HostProcess.Platform));
const executable = Effect.runSync(Effect.service(HostProcess.ExecutablePath));
const host = Effect.runSync(Effect.service(HostProcess.Environment));
const root = NodeFS.realpathSync(NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "hc-")));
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
    const fixture = NodePath.join(root, "reply.cjs");
    NodeFS.writeFileSync(
      fixture,
      String.raw`
      const fs = require("node:fs");
      const cwd = process.cwd();
      const status = value => process.stdout.write("\x1b]7501;state=" + value + "\x1b\\");
      const lines = require("node:readline").createInterface({input:process.stdin,terminal:false});
      lines.on("line", text => {
        status("working");
        if (text.includes("count-41")) {
          const sessionId = "fixture-1";
          const project = "projects/" + cwd.replace(/[^A-Za-z0-9]/g,"-");
          fs.mkdirSync("sessions");
          fs.mkdirSync(project, {recursive:true});
          fs.writeFileSync("sessions/" + process.pid + ".json", JSON.stringify({sessionId, cwd}));
          const records = [
            {type:"user",message:{content:text}},
            {type:"assistant",message:{stop_reason:"end_turn",content:[{type:"text",text:"verified-42"}]}},
          ];
          fs.writeFileSync(project + "/" + sessionId + ".jsonl",
            records.map(row => JSON.stringify({...row,cwd,timestamp:new Date().toISOString()})).join("\n")+"\n");
        }
        console.log("received:" + text);
        status("done");
      });
      status("idle");
    `,
    );
    const echo = [executable, fixture];
    const config: NativeLaunch = {
      cwd: root,
      owner: session,
      chatProjectId: "fixture",
      agents: [
        { agent: "claude", argv: echo, model: null, sessionHome: root },
        { agent: "codex", argv: echo, model: null },
      ],
    };
    const control = (action: HerdrControlInput["action"]) =>
      controlCore(
        socket,
        { coreId: list.coreId, action },
        AbortSignal.timeout(15_000),
        config,
        () => clock.currentTimeMillisUnsafe(),
      );
    const parent = await control({ kind: "start", agent: "codex", parent: null });
    const child = await control({ kind: "start", agent: "claude", parent });
    for (const { address } of [parent, child]) hc("wait", address, "--timeout", "4");
    const relay = async (from: HerdrTarget, to: HerdrTarget, text: string) => {
      await control({ kind: "send", from, target: to, text });
      const view = await observeCore(
        socket,
        { target: to, includeFinished: false },
        AbortSignal.timeout(4000),
        config,
      );
      if (
        !view.output?.text.includes(text) ||
        view.terminals.find((t) => t.address === child.address)?.native?.parent !== parent.address
      ) {
        throw new Error("The isolated Herdr parent and child did not exchange messages.");
      }
    };
    const returned = await control({
      kind: "delegate",
      from: parent,
      target: child,
      text: "count-41",
    });
    if (returned.address !== parent.address) throw new Error("Reply was not routed to the parent.");
    hc("wait", parent.address, "--timeout", "4");
    const report = await observeCore(
      socket,
      { target: parent, includeFinished: false },
      AbortSignal.timeout(4000),
      config,
    );
    if (!report.output?.text.includes('<hc from="' + child.address + '">verified-42</hc>'))
      throw new Error("Missing the verified result or child attribution.");
    const history = new NativeChatIndex();
    const chat = (revision?: string) =>
      observeCore(
        socket,
        {
          target: child,
          includeFinished: true,
          conversation: { screen: false, ...(revision ? { revision } : {}) },
        },
        AbortSignal.timeout(4000),
        config,
        history,
      );
    const view = await chat();
    const messages = view.conversation?.messages;
    if (
      view.output ||
      !view.conversation ||
      messages?.length !== 2 ||
      messages[0]?.from !== parent.address ||
      messages[0]?.text !== "count-41" ||
      messages[1]?.role !== "assistant" ||
      messages[1]?.text !== "verified-42"
    )
      throw new Error("The ordinary chat did not receive the verified native exchange.");
    const cached = await chat(view.conversation.revision);
    if (
      cached.conversation?.revision !== view.conversation.revision ||
      cached.conversation.messages
    )
      throw new Error("Unchanged conversation history was lost or retransmitted.");
    await relay(parent, child, "review-41");
    await relay(child, parent, "answer-42");
    await control({ kind: "key", target: child, key: "esc" });
    await control({ kind: "end", target: child });
    if ((await chat()).conversation?.messages?.[1]?.text !== "verified-42")
      throw new Error("A stopped chat lost its verified history.");
    await control({ kind: "end", target: parent });
    NodeProcess.stdout.write(
      `Herdr Core ${list.version} passed observation, chat history, parent/child launch, verified reply, two-way delivery, keys and shutdown (local fixtures).\n`,
    );
  } finally {
    hc("server", "stop");
  }
} finally {
  NodeFS.rmSync(root, { recursive: true, force: true });
}
