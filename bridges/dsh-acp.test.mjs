// Run with node --test bridges/dsh-acp.test.mjs. The fake executable lives under
// Contents/MacOS so the real bridge can recognize App restarts.
import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeEvents from "node:events";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeReadline from "node:readline";
import * as NodeTest from "node:test";
import * as NodeURL from "node:url";

const HERE = NodePath.dirname(NodeURL.fileURLToPath(import.meta.url));
const BRIDGE = process.env.DSH_ACP_BRIDGE || NodePath.join(HERE, "dsh-acp.mjs"); // override: run the tests against another build
const FAKE = NodePath.join(HERE, "test", "fake-dsh-app.mjs");

let home;
let appDir;
const procs = [];

/** The App's executable: Node, under the App's MacOS folder. */
function appExecutable() {
  const exe = NodePath.join(appDir, "Contents", "MacOS", "Fake DSH");
  NodeFS.mkdirSync(NodePath.dirname(exe), { recursive: true });
  if (!NodeFS.existsSync(exe)) NodeFS.symlinkSync(process.execPath, exe);
  return exe;
}

/** Start a fake App; its launch line goes where the bridge reads it, as the real App's stdout does. */
async function startApp() {
  const exe = appExecutable();
  const script = NodePath.join(appDir, "Contents", "Resources", "fake-dsh-app.mjs");
  NodeFS.mkdirSync(NodePath.dirname(script), { recursive: true });
  NodeFS.copyFileSync(FAKE, script);
  const proc = NodeChildProcess.spawn(exe, [script], {
    stdio: ["ignore", "pipe", "inherit", "ipc"],
  });
  const signals = new NodeEvents.EventEmitter();
  const running = new AbortController();
  proc.once("exit", () => running.abort());
  proc.on("message", (name) => signals.emit(name));
  procs.push(proc);
  const line = await new Promise((ok, bad) => {
    const rl = NodeReadline.createInterface({ input: proc.stdout });
    rl.once("line", ok);
    proc.once("exit", () => bad(new Error("the fake App exited")));
  });
  const m = /(http:\/\/127\.0\.0\.1:\d+)\//.exec(line);
  NodeAssert.ok(m, line);
  const logDir = NodePath.join(home, ".local", "state", "dsh-acp", "app");
  NodeFS.mkdirSync(logDir, { recursive: true, mode: 0o700 });
  NodeFS.writeFileSync(NodePath.join(logDir, "stdout.log"), `${line}\n`);
  const admin = async (what, body = {}) =>
    (await fetch(`${m[1]}/__admin/${what}`, { method: "POST", body: JSON.stringify(body) })).json();
  return {
    proc,
    admin,
    prompted: () => NodeEvents.once(signals, "prompted", { signal: running.signal }),
    unfollowed: () => NodeEvents.once(signals, "unfollowed", { signal: running.signal }),
    push: (type, data) => admin("push", { type, data }),
    frame: (frame) => admin("frame", frame),
    kill: () => {
      proc.kill("SIGKILL");
      return new Promise((r) => (proc.exitCode !== null ? r() : proc.once("exit", r)));
    },
  };
}

/**
 * Start the bridge on stdio; collect what it says. Its `open` fails: the fake App is opened by the tests alone.
 * `open` notes in `<home>/open.env` whether it was given ELECTRON_RUN_AS_NODE and Tianshu's thread wiring.
 */
function startBridge(env = {}) {
  const bin = NodePath.join(home, "bin");
  NodeFS.mkdirSync(bin, { recursive: true });
  NodeFS.writeFileSync(
    NodePath.join(bin, "open"),
    `#!/bin/sh\necho "\${ELECTRON_RUN_AS_NODE-unset} \${T3CODE_THREAD_ID-unset} \${T3_ACP_MCP_AUTHORIZATION-unset} \${DSH_ACP_RESUME_DELAY_MS-unset}" > '${NodePath.join(home, "open.env")}'\necho 'no App to open in tests' >&2\nexit 1\n`,
    { mode: 0o755 },
  );
  const proc = NodeChildProcess.spawn(process.execPath, [BRIDGE], {
    stdio: ["pipe", "pipe", "pipe"],
    env: {
      ...process.env,
      HOME: home,
      PATH: `${bin}:${process.env.PATH}`,
      DSH_APP: appDir,
      DSH_HOME: NodePath.join(home, ".dsh"),
      DSH_ACP_RESUME_DELAY_MS: "100",
      ...env,
    },
  });
  procs.push(proc);
  const waiting = new Map();
  const texts = [];
  const commands = [];
  let stderr = "";
  const output = new NodeEvents.EventEmitter();
  proc.once("close", () => output.emit("close"));
  async function waitForOutput(check) {
    if (check()) return;
    for await (const _ of NodeEvents.on(output, "change", { close: ["close"] })) {
      if (check()) return;
    }
    throw new Error(`Bridge exited before the expected output: ${stderr}`);
  }
  proc.stderr.on("data", (d) => {
    stderr += d;
    output.emit("change");
  });
  NodeReadline.createInterface({ input: proc.stdout }).on("line", (line) => {
    const msg = JSON.parse(line);
    if (msg.id !== undefined && waiting.has(msg.id)) waiting.get(msg.id)(msg);
    const u = msg.params?.update;
    if (msg.method === "session/update" && u?.sessionUpdate === "agent_message_chunk") {
      texts.push(u.content.text);
    }
    if (msg.method === "session/update" && u?.sessionUpdate === "available_commands_update") {
      commands.push({
        sessionId: msg.params.sessionId,
        names: u.availableCommands.map((c) => c.name),
        all: u.availableCommands,
      });
    }
    output.emit("change");
  });
  let n = 0;
  return {
    waitForText: (text) => waitForOutput(() => texts.join("").includes(text)),
    waitForLog: (text) => waitForOutput(() => stderr.includes(text)),
    waitForCommands: () => waitForOutput(() => commands.length > 0),
    texts,
    commands,
    text: () => texts.join(""),
    request: (method, params) =>
      new Promise((ok) => {
        const id = ++n;
        waiting.set(id, ok);
        proc.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
      }),
    notify: (method, params) =>
      proc.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method, params })}\n`),
  };
}

/** A turn is running in the fake App, and `Hel` of its answer has reached the bridge's client. */
async function startTurn(app, bridge) {
  const result = bridge.request("session/prompt", {
    sessionId: "acp-1",
    prompt: [{ type: "text", text: "hi" }],
  });
  await app.prompted();
  await app.frame({ type: "start", turn: 1, step: 1, attemptId: "a1" });
  await app.frame({ type: "chunk", attemptId: "a1", chunk: { type: "text-delta", text: "Hel" } });
  await bridge.waitForText("Hel");
  return { result }; // boxed: an async function would otherwise wait for the whole turn
}

const answer = (text) => ({ turn: 1, step: 1, message: { content: [{ type: "text", text }] } });

NodeTest.beforeEach(() => {
  home = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "dsh-acp-test-"));
  appDir = NodePath.join(home, "Fake DSH.app");
  const state = NodePath.join(home, ".local", "state", "dsh-acp");
  NodeFS.mkdirSync(state, { recursive: true, mode: 0o700 });
  NodeFS.writeFileSync(
    NodePath.join(state, "sessions.json"),
    JSON.stringify({ "acp-1": { dsh: "session-fake", cwd: home } }),
  );
});

NodeTest.afterEach(() => {
  for (const p of procs.splice(0)) p.kill("SIGKILL");
  NodeFS.rmSync(home, { recursive: true, force: true });
});

NodeTest.describe("a turn whose link to the App drops", () => {
  NodeTest.it("without a drop sends the answer once, as before", async () => {
    const app = await startApp();
    const bridge = startBridge();
    const { result } = await startTurn(app, bridge);
    await app.frame({
      type: "chunk",
      attemptId: "a1",
      chunk: { type: "text-delta", text: "lo world" },
    });
    await app.push("assistant/message", answer("Hello world"));
    await app.push("turn/end", { turn: 1, reason: { kind: "completed" } });
    NodeAssert.equal((await result).result.stopReason, "end_turn");
    NodeAssert.equal(bridge.text(), "Hello world");
  });

  NodeTest.it(
    "while the App lives: opens the link again, reads what was missed, and finishes the answer",
    async () => {
      const app = await startApp();
      const bridge = startBridge();
      const { result } = await startTurn(app, bridge);
      await app.admin("drop");
      // The turn goes on in the App while nobody is attached.
      await app.push("assistant/message", answer("Hello world"));
      await app.push("turn/end", { turn: 1, reason: { kind: "completed" } });
      const done = await result;
      NodeAssert.equal(done.result.stopReason, "end_turn");
      NodeAssert.equal(
        bridge.text(),
        "Hello world",
        "the words that went out before the drop are not repeated",
      );
      // The log is on stderr, which can reach the test after the answer on stdout.
      await bridge.waitForLog("resumed session-fake");
    },
  );

  NodeTest.it("whose answer finished during the drop with nothing streamed after it", async () => {
    const app = await startApp();
    const bridge = startBridge();
    const { result } = await startTurn(app, bridge);
    await app.admin("drop");
    await app.push("assistant/message", {
      turn: 1,
      step: 2,
      message: { content: [{ type: "text", text: " And more." }] },
    });
    await app.push("turn/end", { turn: 1, reason: { kind: "completed" } });
    NodeAssert.equal((await result).result.stopReason, "end_turn");
    NodeAssert.equal(bridge.text(), "Hel And more.");
  });

  NodeTest.it("with the App gone fails the turn and says so, and does not wait", async () => {
    const app = await startApp();
    const bridge = startBridge();
    const { result } = await startTurn(app, bridge);
    await app.kill();
    const done = await result;
    NodeAssert.equal(done.result, undefined, JSON.stringify(done));
    NodeAssert.match(done.error.message, /DSH App 退出了/);
    NodeAssert.equal(
      bridge.text(),
      "Hel",
      "the words that went out before are kept, and the reason is not written as the agent's own",
    );
  });

  NodeTest.it(
    "with the App restarted fails the turn and says so: the turn it took is not coming back",
    async () => {
      const app = await startApp();
      const bridge = startBridge();
      const { result } = await startTurn(app, bridge);
      const second = await startApp(); // another process under the same App path
      await app.kill();
      const done = await result;
      NodeAssert.equal(done.result, undefined, JSON.stringify(done));
      NodeAssert.match(done.error.message, /中途重启了/);
      await second.kill();
    },
  );

  NodeTest.it(
    "with the App alive but not taking connections gives up after the tries, and fails the turn saying what happened",
    async () => {
      const app = await startApp();
      const bridge = startBridge();
      const { result } = await startTurn(app, bridge);
      await app.admin("refuse");
      await app.admin("drop");
      const done = await result;
      NodeAssert.equal(done.result, undefined, JSON.stringify(done));
      NodeAssert.match(done.error.message, /重连 6 次没接上/);
      NodeAssert.doesNotMatch(done.error.message, /App 退出或重启了/);
    },
  );
});

NodeTest.describe("a turn that fails in the App", () => {
  NodeTest.it(
    "a message the App refuses fails the prompt with the App's reason; nothing is written as the agent's",
    async () => {
      const app = await startApp();
      await app.admin("rejectPrompt", {
        on: true,
        error: { code: "E_SESSION_LOCKED", message: "the session is locked by another client" },
      });
      const bridge = startBridge();
      const done = await bridge.request("session/prompt", {
        sessionId: "acp-1",
        prompt: [{ type: "text", text: "hi" }],
      });
      NodeAssert.equal(done.result, undefined, JSON.stringify(done));
      NodeAssert.match(done.error.message, /locked by another client/);
      NodeAssert.match(done.error.message, /没有发到 DSH/);
      NodeAssert.equal(bridge.text(), "");
    },
  );

  NodeTest.it(
    "a turn the App ends with an error fails the prompt with the reason; what went out before is kept",
    async () => {
      const app = await startApp();
      const bridge = startBridge();
      const { result } = await startTurn(app, bridge);
      await app.push("turn/end", {
        turn: 1,
        reason: {
          kind: "error",
          error: { message: "model quota exhausted", code: "RATE_LIMITED" },
        },
      });
      const done = await result;
      NodeAssert.equal(done.result, undefined, JSON.stringify(done));
      NodeAssert.match(done.error.message, /model quota exhausted/);
      NodeAssert.equal(bridge.text(), "Hel");
    },
  );

  NodeTest.it(
    "a turn the App closed after a crash, as interrupted, fails the prompt too",
    async () => {
      const app = await startApp();
      const bridge = startBridge();
      const { result } = await startTurn(app, bridge);
      await app.push("turn/end", { turn: 1, reason: { kind: "interrupted" } });
      const done = await result;
      NodeAssert.equal(done.result, undefined, JSON.stringify(done));
      NodeAssert.match(done.error.message, /这一轮没有做完/);
    },
  );
});

NodeTest.describe("a message sent while DSH is busy with another turn", () => {
  /** DSH is in turn 7 (one it began by itself) when the message comes; the message waits for turn 8. */
  async function sendWhileBusy(app, bridge, target) {
    await app.admin("busy", { target });
    const result = bridge.request("session/prompt", {
      sessionId: "acp-1",
      prompt: [{ type: "text", text: "continue" }],
    });
    await app.prompted();
    await app.push("step/start", { turn: 7, step: 1 });
    await app.frame({ type: "start", turn: 7, step: 1, attemptId: "b1" });
    await app.frame({
      type: "chunk",
      attemptId: "b1",
      chunk: { type: "text-delta", text: "Reading the subagent's report." },
    });
    await app.push("assistant/message", {
      turn: 7,
      step: 1,
      message: { content: [{ type: "text", text: "Reading the subagent's report." }] },
    });
    await app.push("tool/call", {
      turn: 7,
      callId: "c1",
      name: "bash",
      arguments: { command: "ls" },
    });
    await app.push("tool/result", {
      turn: 7,
      message: { toolCallId: "c1", content: [{ type: "text", text: "ok" }] },
    });
    return { result };
  }

  NodeTest.it(
    "shows the running turn as it goes, and ends with the turn that took the message",
    async () => {
      const app = await startApp();
      const bridge = startBridge();
      const { result } = await sendWhileBusy(app, bridge, "next-turn");
      await bridge.waitForText("Reading the subagent's report.");
      NodeAssert.match(bridge.text(), /还在忙另一件事/);
      await app.push("turn/end", { turn: 7, reason: { kind: "completed" } });
      await app.push("turn/start", { turn: 8 });
      NodeAssert.equal(
        await Promise.race([
          bridge.waitForText("轮到你这条消息了").then(() => "started"),
          result.then(() => "ended"),
        ]),
        "started",
        "the turn before the message does not end this run",
      );
      await app.push("assistant/message", answer8("Your answer."));
      await app.push("turn/end", { turn: 8, reason: { kind: "completed" } });
      NodeAssert.equal((await result).result.stopReason, "end_turn");
      const text = bridge.text();
      NodeAssert.ok(
        text.indexOf("Reading the subagent's report.") < text.indexOf("轮到你这条消息了"),
      );
      NodeAssert.ok(text.trimEnd().endsWith("Your answer."));
      NodeAssert.equal(
        text.split("Reading the subagent's report.").length,
        2,
        "streamed words are not sent again",
      );
    },
  );

  NodeTest.it("put into the running turn, ends with that turn", async () => {
    const app = await startApp();
    const bridge = startBridge();
    const { result } = await sendWhileBusy(app, bridge, "next-step");
    await bridge.waitForText("Reading the subagent's report.");
    await app.push("assistant/message", {
      turn: 7,
      step: 2,
      message: { content: [{ type: "text", text: " Done, and noted your message." }] },
    });
    await app.push("turn/end", { turn: 7, reason: { kind: "completed" } });
    NodeAssert.equal((await result).result.stopReason, "end_turn");
    NodeAssert.match(bridge.text(), /noted your message\.$/);
  });

  async function stopWhileWaiting(app, bridge, result) {
    const detached = app.unfollowed();
    bridge.notify("session/cancel", { sessionId: "acp-1" });
    const [response] = await Promise.all([result, detached]);
    NodeAssert.equal((await app.admin("noop")).cancels, 1);
    return response;
  }

  NodeTest.it(
    "and stopped while it waits is taken out of the App's queue, and ends at once as cancelled",
    async () => {
      const app = await startApp();
      const bridge = startBridge();
      const { result } = await sendWhileBusy(app, bridge, "next-turn");
      await bridge.waitForText("Reading the subagent's report.");
      const stop = await stopWhileWaiting(app, bridge, result);
      NodeAssert.equal(stop.result.stopReason, "cancelled");
      const after = await app.admin("noop");
      NodeAssert.deepEqual(after.queueRuns, [], "the App never ran the message");
      NodeAssert.deepEqual(
        after.queueCalls.map((c) => [c.itemId, c.action.kind]),
        [["msg-1", "remove"]],
      );
      // Had the message stayed, the App would have run it as a turn: nothing of it is passed on.
      await app.push("assistant/message", answer8("Ran anyway."));
      await app.push("turn/end", { turn: 8, reason: { kind: "completed" } });
      NodeAssert.doesNotMatch(bridge.text(), /Ran anyway|轮到你这条消息了/);
    },
  );

  NodeTest.it(
    "and stopped while it waits, with an App that cannot take it out of the queue, says it is still waiting there",
    async () => {
      const app = await startApp();
      await app.admin("queueApi", { on: false });
      const bridge = startBridge();
      const { result } = await sendWhileBusy(app, bridge, "next-turn");
      await bridge.waitForText("Reading the subagent's report.");
      const done = await stopWhileWaiting(app, bridge, result);
      NodeAssert.equal(
        done.result,
        undefined,
        `answered as if it had stopped: ${JSON.stringify(done.result)}`,
      );
      NodeAssert.match(done.error.message, /仍在 DSH App 里排队/);
      // Tianshu stops a turn the user stopped without showing why the agent failed, so the answer says it too.
      NodeAssert.match(bridge.text(), /仍在 DSH App 里排队/);
      NodeAssert.deepEqual(
        (await app.admin("noop")).queueRuns,
        ["msg-1"],
        "which is true: the App ran it",
      );
      // The App ran the message as a turn, streaming before it answered the cancel: nothing of it is passed on.
      await app.push("assistant/message", answer8("Ran anyway."));
      await app.push("turn/end", { turn: 8, reason: { kind: "completed" } });
      NodeAssert.doesNotMatch(bridge.text(), /Ran anyway|Streamed|轮到你这条消息了/);
    },
  );

  NodeTest.it(
    "put into the running turn and stopped before that turn takes it is taken out as well",
    async () => {
      const app = await startApp();
      const bridge = startBridge();
      const { result } = await sendWhileBusy(app, bridge, "next-step");
      await bridge.waitForText("Reading the subagent's report.");
      const stop = await stopWhileWaiting(app, bridge, result);
      NodeAssert.equal(stop.result.stopReason, "cancelled");
      const after = await app.admin("noop");
      // A cancel hands a message the running turn had not taken back to the queue, where the next turn runs it.
      NodeAssert.deepEqual(
        after.queueRuns,
        [],
        "taken out before that: the App never ran the message",
      );
      NodeAssert.deepEqual(
        after.queueCalls.map((c) => [c.itemId, c.action.kind]),
        [["msg-1", "remove"]],
      );
      await app.push("assistant/message", answer8("Ran anyway."));
      await app.push("turn/end", { turn: 8, reason: { kind: "completed" } });
      NodeAssert.doesNotMatch(bridge.text(), /Ran anyway|轮到你这条消息了/);
    },
  );
});

const answer8 = (text) => ({ turn: 8, step: 1, message: { content: [{ type: "text", text }] } });

NodeTest.describe("the DSH mode (preset)", () => {
  NodeTest.it(
    "asked for after the session started does not fail the message, and the answer says why",
    async () => {
      const app = await startApp();
      const bridge = startBridge();
      const set = await bridge.request("session/set_config_option", {
        sessionId: "acp-1",
        configId: "preset",
        value: "ptc",
      });
      NodeAssert.equal(set.error, undefined, JSON.stringify(set.error));
      const { result } = await startTurn(app, bridge);
      await app.push("assistant/message", answer("Hello world"));
      await app.push("turn/end", { turn: 1, reason: { kind: "completed" } });
      NodeAssert.equal((await result).result.stopReason, "end_turn");
      NodeAssert.match(bridge.text(), /这个 DSH 会话是「标准」模式/);
      NodeAssert.match(bridge.text(), /「PTC」/);
      // Asked again with the next message: not said again.
      await bridge.request("session/set_config_option", {
        sessionId: "acp-1",
        configId: "preset",
        value: "ptc",
      });
      const before = bridge.text().length;
      const again = bridge.request("session/prompt", {
        sessionId: "acp-1",
        prompt: [{ type: "text", text: "more" }],
      });
      await app.prompted();
      await app.push("assistant/message", {
        turn: 1,
        step: 2,
        message: { content: [{ type: "text", text: "More." }] },
      });
      await app.push("turn/end", { turn: 1, reason: { kind: "completed" } });
      NodeAssert.equal((await again).result.stopReason, "end_turn");
      NodeAssert.doesNotMatch(bridge.text().slice(before), /只能在会话开头选模式/);
    },
  );

  NodeTest.it(
    "asked for after the session started, the same as the session's, says nothing",
    async () => {
      const app = await startApp();
      const bridge = startBridge();
      await bridge.request("session/set_config_option", {
        sessionId: "acp-1",
        configId: "preset",
        value: "standard",
      });
      const { result } = await startTurn(app, bridge);
      await app.frame({
        type: "chunk",
        attemptId: "a1",
        chunk: { type: "text-delta", text: "lo world" },
      });
      await app.push("assistant/message", answer("Hello world"));
      await app.push("turn/end", { turn: 1, reason: { kind: "completed" } });
      NodeAssert.equal((await result).result.stopReason, "end_turn");
      NodeAssert.equal(bridge.text(), "Hello world");
    },
  );

  NodeTest.it(
    "not named for a new session (a conversation switched to DSH) is the mode chosen last",
    async () => {
      const app = await startApp();
      const bridge = startBridge();
      const first = await bridge.request("session/new", { cwd: home, mcpServers: [] });
      await bridge.request("session/set_config_option", {
        sessionId: first.result.sessionId,
        configId: "preset",
        value: "ptc",
      });
      const second = await bridge.request("session/new", { cwd: home, mcpServers: [] });
      const result = bridge.request("session/prompt", {
        sessionId: second.result.sessionId,
        prompt: [{ type: "text", text: "hi" }],
      });
      await app.prompted();
      NodeAssert.equal((await app.admin("noop")).lastCreate?.agentPreset, "ptc");
      await app.push("assistant/message", answer("ok"));
      await app.push("turn/end", { turn: 1, reason: { kind: "completed" } });
      NodeAssert.equal((await result).result.stopReason, "end_turn");
    },
  );
});

NodeTest.describe("a message the App cannot be reached for", () => {
  const send = (bridge) =>
    bridge.request("session/prompt", {
      sessionId: "acp-1",
      prompt: [{ type: "text", text: "hi" }],
    });

  const notOpenedByUs = () =>
    NodeFS.rmSync(NodePath.join(home, ".local", "state", "dsh-acp", "app", "stdout.log"));

  NodeTest.it(
    "opened elsewhere while DSH is working: leaves the App alone and fails the prompt, to send again",
    async () => {
      const app = await startApp();
      notOpenedByUs();
      const session = NodePath.join(home, ".dsh", "sessions", "--work--", "session-busy");
      NodeFS.mkdirSync(session, { recursive: true });
      NodeFS.writeFileSync(NodePath.join(session, "session.v4.jsonl"), "{}\n"); // written just now: a turn is running
      const bridge = startBridge();
      const done = await send(bridge);
      NodeAssert.equal(done.result, undefined);
      NodeAssert.match(done.error.message, /还在干活，天枢不去关它/);
      NodeAssert.match(done.error.message, /没有发到 DSH，可以直接重发/);
      NodeAssert.equal(bridge.text(), "");
      NodeAssert.equal(app.proc.exitCode, null, "the App is still running");
      NodeAssert.equal(app.proc.signalCode, null);
      await app.kill();
    },
  );

  NodeTest.it("opened elsewhere while DSH is idle: quits it and opens it again", async () => {
    const app = await startApp();
    notOpenedByUs();
    const bridge = startBridge();
    const done = await send(bridge);
    NodeAssert.equal(app.proc.signalCode, "SIGTERM", "the App was asked to quit");
    // `open` fails in the tests, so the reopening fails here; with the real App it is opened.
    NodeAssert.match(done.error.message, /没能打开 DSH App：no App to open in tests/);
    NodeAssert.doesNotMatch(done.error.message, /不是天枢打开的/);
  });

  NodeTest.it(
    "does not take a `dsh` run in Node mode, or a command naming the App, for the App",
    async () => {
      const script = NodePath.join(home, "dsh-cli.mjs");
      NodeFS.writeFileSync(script, "process.stdin.resume();\n");
      const cli = NodeChildProcess.spawn(appExecutable(), ["--expose-internals", script], {
        stdio: ["pipe", "ignore", "ignore"],
      });
      const naming = NodeChildProcess.spawn(
        process.execPath,
        [script, `${appDir}/Contents/MacOS/`],
        { stdio: ["pipe", "ignore", "ignore"] },
      );
      procs.push(cli, naming);
      await Promise.all([NodeEvents.once(cli, "spawn"), NodeEvents.once(naming, "spawn")]);
      const bridge = startBridge();
      const done = await send(bridge);
      // Nothing that is the App is running: the bridge tries to open it (the fake path is no App, so that fails).
      NodeAssert.match(done.error.message, /没能打开 DSH App：no App to open in tests/);
    },
  );

  NodeTest.it("opens the App without ELECTRON_RUN_AS_NODE or Tianshu's thread wiring", async () => {
    // Tianshu's server runs the bridge with them; the App opened with ELECTRON_RUN_AS_NODE runs as Node and exits.
    const bridge = startBridge({
      ELECTRON_RUN_AS_NODE: "1",
      T3CODE_THREAD_ID: "t-1",
      T3_ACP_MCP_AUTHORIZATION: "x",
    });
    const done = await send(bridge);
    NodeAssert.match(done.error.message, /没能打开 DSH App：no App to open in tests/);
    // The rest of the environment still reaches the App.
    NodeAssert.equal(
      NodeFS.readFileSync(NodePath.join(home, "open.env"), "utf8").trim(),
      "unset unset unset 100",
    );
  });
});

NodeTest.describe("skills", () => {
  const skill = (root, name, front) => {
    NodeFS.mkdirSync(NodePath.join(home, root, name), { recursive: true });
    NodeFS.writeFileSync(
      NodePath.join(home, root, name, "SKILL.md"),
      `---\nname: ${name}\n${front}\n---\n\nbody\n`,
    );
  };

  NodeTest.it("are offered as $name commands once a session is opened", async () => {
    skill(".dsh/skills", "brief", "description: 写一份案情简报\ndisable-model-invocation: true");
    skill(".dsh/skills", "plumbing", "description: worker only\nuser-invocable: false");
    skill(".agents/skills", "plumbing", "description: shadowed by the hidden one above");
    skill(".agents/skills", "notes", "description: >\n  folded\n  text");
    const bridge = startBridge();
    const created = await bridge.request("session/new", { cwd: home, mcpServers: [] });
    await bridge.waitForCommands();
    const offer = bridge.commands[0];
    NodeAssert.equal(offer.sessionId, created.result.sessionId);
    NodeAssert.deepEqual(offer.names, ["$brief", "$notes"]);
    NodeAssert.equal(offer.all[0].description, "写一份案情简报");
    NodeAssert.equal(offer.all[1].description, "folded text");
  });

  NodeTest.it("named as $name reach the App as /name; other $words stay", async () => {
    skill(".dsh/skills", "brief", "description: brief");
    const app = await startApp();
    const bridge = startBridge();
    const result = bridge.request("session/prompt", {
      sessionId: "acp-1",
      prompt: [{ type: "text", text: "$brief 这件事 costs $5, $unknown stays" }],
    });
    await app.prompted();
    const sent = (await app.admin("noop")).lastPrompt.find((b) => b.type === "text").text;
    NodeAssert.equal(sent, "/brief 这件事 costs $5, $unknown stays");
    await app.push("assistant/message", answer("ok"));
    await app.push("turn/end", { turn: 1, reason: { kind: "completed" } });
    NodeAssert.equal((await result).result.stopReason, "end_turn");
  });
});
