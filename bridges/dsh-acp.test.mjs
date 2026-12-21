/**
 * dsh-acp against a fake App (test/fake-dsh-app.mjs): dropped links, failed turns, and stopped queued messages.
 * Run with: node --test bridges/dsh-acp.test.mjs
 *
 * The fake runs as a process whose executable lies in `<App>/Contents/MacOS/` (a link to Node), which is how the
 * bridge tells that the App is running and whether it is the same process as before.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { afterEach, beforeEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BRIDGE = process.env.DSH_ACP_BRIDGE || path.join(HERE, "dsh-acp.mjs"); // override: run the tests against another build
const FAKE = path.join(HERE, "test", "fake-dsh-app.mjs");

let home;
let appDir;
const procs = [];

const until = async (test, what, ms = 8_000) => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 20))) {
    if (await test()) return;
  }
  throw new Error(`timed out waiting for ${what}`);
};

/** The App's executable: Node, under the App's MacOS folder. */
function appExecutable() {
  const exe = path.join(appDir, "Contents", "MacOS", "Fake DSH");
  fs.mkdirSync(path.dirname(exe), { recursive: true });
  if (!fs.existsSync(exe)) fs.symlinkSync(process.execPath, exe);
  return exe;
}

/** Start a fake App; its launch line goes where the bridge reads it, as the real App's stdout does. */
async function startApp() {
  const exe = appExecutable();
  const script = path.join(appDir, "Contents", "Resources", "fake-dsh-app.mjs");
  fs.mkdirSync(path.dirname(script), { recursive: true });
  fs.copyFileSync(FAKE, script);
  const proc = spawn(exe, [script], { stdio: ["ignore", "pipe", "inherit"] });
  procs.push(proc);
  const line = await new Promise((ok, bad) => {
    const rl = readline.createInterface({ input: proc.stdout });
    rl.once("line", ok);
    proc.once("exit", () => bad(new Error("the fake App exited")));
  });
  const m = /(http:\/\/127\.0\.0\.1:\d+)\//.exec(line);
  assert.ok(m, line);
  const logDir = path.join(home, ".local", "state", "dsh-acp", "app");
  fs.mkdirSync(logDir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(logDir, "stdout.log"), `${line}\n`);
  const admin = async (what, body = {}) =>
    (await fetch(`${m[1]}/__admin/${what}`, { method: "POST", body: JSON.stringify(body) })).json();
  return {
    proc,
    admin,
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
  const bin = path.join(home, "bin");
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(
    path.join(bin, "open"),
    `#!/bin/sh\necho "\${ELECTRON_RUN_AS_NODE-unset} \${T3CODE_THREAD_ID-unset} \${T3_ACP_MCP_AUTHORIZATION-unset} \${DSH_ACP_RESUME_DELAY_MS-unset}" > '${path.join(home, "open.env")}'\necho 'no App to open in tests' >&2\nexit 1\n`,
    { mode: 0o755 },
  );
  const proc = spawn(process.execPath, [BRIDGE], {
    stdio: ["pipe", "pipe", "pipe"],
    env: {
      ...process.env,
      HOME: home,
      PATH: `${bin}:${process.env.PATH}`,
      DSH_APP: appDir,
      DSH_ACP_RESUME_DELAY_MS: "100",
      ...env,
    },
  });
  procs.push(proc);
  const waiting = new Map();
  const texts = [];
  const commands = [];
  let stderr = "";
  proc.stderr.on("data", (d) => (stderr += d));
  readline.createInterface({ input: proc.stdout }).on("line", (line) => {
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
  });
  let n = 0;
  return {
    texts,
    commands,
    text: () => texts.join(""),
    stderr: () => stderr,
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
  // The prompt makes the fake App record the turn's first two events (seq 11 and 12); the bridge then takes them.
  await until(async () => (await app.admin("noop")).seq >= 12, "the prompt to reach the App");
  await new Promise((r) => setTimeout(r, 200));
  await app.frame({ type: "start", turn: 1, step: 1, attemptId: "a1" });
  await app.frame({ type: "chunk", attemptId: "a1", chunk: { type: "text-delta", text: "Hel" } });
  try {
    await until(() => bridge.text().includes("Hel"), "the first words");
  } catch (e) {
    throw new Error(
      `${e.message}\n--- bridge stderr:\n${bridge.stderr()}\n--- said so far: ${JSON.stringify(bridge.texts)}`,
    );
  }
  return { result }; // boxed: an async function would otherwise wait for the whole turn
}

const answer = (text) => ({ turn: 1, step: 1, message: { content: [{ type: "text", text }] } });

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-acp-test-"));
  appDir = path.join(home, "Fake DSH.app");
  const state = path.join(home, ".local", "state", "dsh-acp");
  fs.mkdirSync(state, { recursive: true, mode: 0o700 });
  fs.writeFileSync(
    path.join(state, "sessions.json"),
    JSON.stringify({ "acp-1": { dsh: "session-fake", cwd: home } }),
  );
});

afterEach(() => {
  for (const p of procs.splice(0)) p.kill("SIGKILL");
  fs.rmSync(home, { recursive: true, force: true });
});

describe("a turn whose link to the App drops", { timeout: 60_000 }, () => {
  it("without a drop sends the answer once, as before", { timeout: 15_000 }, async () => {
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
    assert.equal((await result).result.stopReason, "end_turn");
    assert.equal(bridge.text(), "Hello world");
  });

  it(
    "while the App lives: opens the link again, reads what was missed, and finishes the answer",
    { timeout: 15_000 },
    async () => {
      const app = await startApp();
      const bridge = startBridge();
      const { result } = await startTurn(app, bridge);
      await app.admin("drop");
      // The turn goes on in the App while nobody is attached.
      await app.push("assistant/message", answer("Hello world"));
      await app.push("turn/end", { turn: 1, reason: { kind: "completed" } });
      const done = await result;
      assert.equal(done.result.stopReason, "end_turn");
      assert.equal(
        bridge.text(),
        "Hello world",
        "the words that went out before the drop are not repeated",
      );
      // The log is on stderr, which can reach the test after the answer on stdout.
      await until(() => /resumed session-fake/.test(bridge.stderr()), "the resume in the log", 3_000);
    },
  );

  it(
    "whose answer finished during the drop with nothing streamed after it",
    { timeout: 15_000 },
    async () => {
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
      assert.equal((await result).result.stopReason, "end_turn");
      assert.equal(bridge.text(), "Hel And more.");
    },
  );

  it("with the App gone fails the turn and says so, and does not wait", { timeout: 15_000 }, async () => {
    const app = await startApp();
    const bridge = startBridge();
    const { result } = await startTurn(app, bridge);
    await app.kill();
    const done = await result;
    assert.equal(done.result, undefined, JSON.stringify(done));
    assert.match(done.error.message, /DSH App 退出了/);
    assert.equal(
      bridge.text(),
      "Hel",
      "the words that went out before are kept, and the reason is not written as the agent's own",
    );
  });

  it(
    "with the App restarted fails the turn and says so: the turn it took is not coming back",
    { timeout: 15_000 },
    async () => {
      const app = await startApp();
      const bridge = startBridge();
      const { result } = await startTurn(app, bridge);
      const second = await startApp(); // another process under the same App path
      await app.kill();
      const done = await result;
      assert.equal(done.result, undefined, JSON.stringify(done));
      assert.match(done.error.message, /中途重启了/);
      await second.kill();
    },
  );

  it(
    "with the App alive but not taking connections gives up after the tries, and fails the turn saying what happened",
    { timeout: 15_000 },
    async () => {
      const app = await startApp();
      const bridge = startBridge();
      const { result } = await startTurn(app, bridge);
      await app.admin("refuse");
      await app.admin("drop");
      const done = await result;
      assert.equal(done.result, undefined, JSON.stringify(done));
      assert.match(done.error.message, /重连 6 次没接上/);
      assert.doesNotMatch(done.error.message, /App 退出或重启了/);
    },
  );
});

describe("a turn that fails in the App", { timeout: 60_000 }, () => {
  it(
    "a message the App refuses fails the prompt with the App's reason; nothing is written as the agent's",
    { timeout: 15_000 },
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
      assert.equal(done.result, undefined, JSON.stringify(done));
      assert.match(done.error.message, /locked by another client/);
      assert.match(done.error.message, /没有发到 DSH/);
      assert.equal(bridge.text(), "");
    },
  );

  it(
    "a turn the App ends with an error fails the prompt with the reason; what went out before is kept",
    { timeout: 15_000 },
    async () => {
      const app = await startApp();
      const bridge = startBridge();
      const { result } = await startTurn(app, bridge);
      await app.push("turn/end", {
        turn: 1,
        reason: { kind: "error", error: { message: "model quota exhausted", code: "RATE_LIMITED" } },
      });
      const done = await result;
      assert.equal(done.result, undefined, JSON.stringify(done));
      assert.match(done.error.message, /model quota exhausted/);
      assert.equal(bridge.text(), "Hel");
    },
  );

  it("a turn the App closed after a crash, as interrupted, fails the prompt too", { timeout: 15_000 }, async () => {
    const app = await startApp();
    const bridge = startBridge();
    const { result } = await startTurn(app, bridge);
    await app.push("turn/end", { turn: 1, reason: { kind: "interrupted" } });
    const done = await result;
    assert.equal(done.result, undefined, JSON.stringify(done));
    assert.match(done.error.message, /这一轮没有做完/);
  });
});

describe("a message sent while DSH is busy with another turn", { timeout: 60_000 }, () => {
  /** DSH is in turn 7 (one it began by itself) when the message comes; the message waits for turn 8. */
  async function sendWhileBusy(app, bridge, target) {
    await app.admin("busy", { target });
    const result = bridge.request("session/prompt", {
      sessionId: "acp-1",
      prompt: [{ type: "text", text: "continue" }],
    });
    await until(async () => (await app.admin("noop")).seq >= 11, "the prompt to be queued");
    await new Promise((r) => setTimeout(r, 200));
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

  it(
    "shows the running turn as it goes, and ends with the turn that took the message",
    { timeout: 15_000 },
    async () => {
      const app = await startApp();
      const bridge = startBridge();
      const { result } = await sendWhileBusy(app, bridge, "next-turn");
      await until(
        () => bridge.text().includes("Reading the subagent's report."),
        "the running turn's words",
      );
      assert.match(bridge.text(), /还在忙另一件事/);
      let settled = false;
      result.then(() => (settled = true));
      await app.push("turn/end", { turn: 7, reason: { kind: "completed" } });
      await new Promise((r) => setTimeout(r, 300));
      assert.equal(settled, false, "the turn before the message does not end this run");
      await app.push("turn/start", { turn: 8 });
      await app.push("assistant/message", answer8("Your answer."));
      await app.push("turn/end", { turn: 8, reason: { kind: "completed" } });
      assert.equal((await result).result.stopReason, "end_turn");
      const text = bridge.text();
      assert.ok(text.indexOf("Reading the subagent's report.") < text.indexOf("轮到你这条消息了"));
      assert.ok(text.trimEnd().endsWith("Your answer."));
      assert.equal(
        text.split("Reading the subagent's report.").length,
        2,
        "streamed words are not sent again",
      );
    },
  );

  it("put into the running turn, ends with that turn", { timeout: 15_000 }, async () => {
    const app = await startApp();
    const bridge = startBridge();
    const { result } = await sendWhileBusy(app, bridge, "next-step");
    await until(
      () => bridge.text().includes("Reading the subagent's report."),
      "the running turn's words",
    );
    await app.push("assistant/message", {
      turn: 7,
      step: 2,
      message: { content: [{ type: "text", text: " Done, and noted your message." }] },
    });
    await app.push("turn/end", { turn: 7, reason: { kind: "completed" } });
    assert.equal((await result).result.stopReason, "end_turn");
    assert.match(bridge.text(), /noted your message\.$/);
  });

  /** Stop the waiting message; resolves once the App has taken the cancel, and gives the prompt a moment to answer. */
  async function stopWhileWaiting(app, bridge, result) {
    let settled = false;
    let response = null;
    result.then((r) => {
      settled = true;
      response = r;
    });
    bridge.notify("session/cancel", { sessionId: "acp-1" });
    await until(async () => (await app.admin("noop")).cancels === 1, "the cancel to reach the App");
    await new Promise((r) => setTimeout(r, 300));
    return {
      settled: () => settled,
      response: () => response,
    };
  }

  it(
    "and stopped while it waits is taken out of the App's queue, and ends at once as cancelled",
    { timeout: 15_000 },
    async () => {
      const app = await startApp();
      const bridge = startBridge();
      const { result } = await sendWhileBusy(app, bridge, "next-turn");
      await until(
        () => bridge.text().includes("Reading the subagent's report."),
        "the running turn's words",
      );
      const stop = await stopWhileWaiting(app, bridge, result);
      assert.equal(stop.settled(), true, "the prompt is answered once the message is out of the queue");
      assert.equal(stop.response().result.stopReason, "cancelled");
      const after = await app.admin("noop");
      assert.deepEqual(after.queueRuns, [], "the App never ran the message");
      assert.deepEqual(
        after.queueCalls.map((c) => [c.itemId, c.action.kind]),
        [["msg-1", "remove"]],
      );
      // Had the message stayed, the App would have run it as a turn: nothing of it is passed on.
      await app.push("assistant/message", answer8("Ran anyway."));
      await app.push("turn/end", { turn: 8, reason: { kind: "completed" } });
      await new Promise((r) => setTimeout(r, 300));
      assert.doesNotMatch(bridge.text(), /Ran anyway|轮到你这条消息了/);
    },
  );

  it(
    "and stopped while it waits, with an App that cannot take it out of the queue, says it is still waiting there",
    { timeout: 15_000 },
    async () => {
      const app = await startApp();
      await app.admin("queueApi", { on: false });
      const bridge = startBridge();
      const { result } = await sendWhileBusy(app, bridge, "next-turn");
      await until(
        () => bridge.text().includes("Reading the subagent's report."),
        "the running turn's words",
      );
      const stop = await stopWhileWaiting(app, bridge, result);
      assert.equal(stop.settled(), true, "the prompt is answered once the App has taken the cancel");
      const done = stop.response();
      assert.equal(done.result, undefined, `answered as if it had stopped: ${JSON.stringify(done.result)}`);
      assert.match(done.error.message, /仍在 DSH App 里排队/);
      // Tianshu stops a turn the user stopped without showing why the agent failed, so the answer says it too.
      assert.match(bridge.text(), /仍在 DSH App 里排队/);
      assert.deepEqual((await app.admin("noop")).queueRuns, ["msg-1"], "which is true: the App ran it");
      // The App ran the message as a turn, streaming before it answered the cancel: nothing of it is passed on.
      await app.push("assistant/message", answer8("Ran anyway."));
      await app.push("turn/end", { turn: 8, reason: { kind: "completed" } });
      await new Promise((r) => setTimeout(r, 300));
      assert.doesNotMatch(bridge.text(), /Ran anyway|Streamed|轮到你这条消息了/);
    },
  );

  it(
    "put into the running turn and stopped before that turn takes it is taken out as well",
    { timeout: 15_000 },
    async () => {
      const app = await startApp();
      const bridge = startBridge();
      const { result } = await sendWhileBusy(app, bridge, "next-step");
      await until(
        () => bridge.text().includes("Reading the subagent's report."),
        "the running turn's words",
      );
      const stop = await stopWhileWaiting(app, bridge, result);
      assert.equal(stop.settled(), true, "the prompt is answered once the App has taken the cancel");
      assert.equal(stop.response().result.stopReason, "cancelled");
      const after = await app.admin("noop");
      // A cancel hands a message the running turn had not taken back to the queue, where the next turn runs it.
      assert.deepEqual(after.queueRuns, [], "taken out before that: the App never ran the message");
      assert.deepEqual(
        after.queueCalls.map((c) => [c.itemId, c.action.kind]),
        [["msg-1", "remove"]],
      );
      await app.push("assistant/message", answer8("Ran anyway."));
      await app.push("turn/end", { turn: 8, reason: { kind: "completed" } });
      await new Promise((r) => setTimeout(r, 300));
      assert.doesNotMatch(bridge.text(), /Ran anyway|轮到你这条消息了/);
    },
  );
});

const answer8 = (text) => ({ turn: 8, step: 1, message: { content: [{ type: "text", text }] } });

describe("the DSH mode (preset)", { timeout: 60_000 }, () => {
  it(
    "asked for after the session started does not fail the message, and the answer says why",
    { timeout: 15_000 },
    async () => {
      const app = await startApp();
      const bridge = startBridge();
      const set = await bridge.request("session/set_config_option", {
        sessionId: "acp-1",
        configId: "preset",
        value: "ptc",
      });
      assert.equal(set.error, undefined, JSON.stringify(set.error));
      const { result } = await startTurn(app, bridge);
      await app.push("assistant/message", answer("Hello world"));
      await app.push("turn/end", { turn: 1, reason: { kind: "completed" } });
      assert.equal((await result).result.stopReason, "end_turn");
      assert.match(bridge.text(), /这个 DSH 会话是「标准」模式/);
      assert.match(bridge.text(), /「PTC」/);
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
      await until(
        async () => (await app.admin("noop")).seq >= 16,
        "the second prompt to reach the App",
      );
      await new Promise((r) => setTimeout(r, 200));
      await app.push("assistant/message", {
        turn: 1,
        step: 2,
        message: { content: [{ type: "text", text: "More." }] },
      });
      await app.push("turn/end", { turn: 1, reason: { kind: "completed" } });
      assert.equal((await again).result.stopReason, "end_turn");
      assert.doesNotMatch(bridge.text().slice(before), /只能在会话开头选模式/);
    },
  );

  it(
    "asked for after the session started, the same as the session's, says nothing",
    { timeout: 15_000 },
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
      assert.equal((await result).result.stopReason, "end_turn");
      assert.equal(bridge.text(), "Hello world");
    },
  );

  it(
    "not named for a new session (a conversation switched to DSH) is the mode chosen last",
    { timeout: 15_000 },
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
      await until(async () => (await app.admin("noop")).seq >= 12, "the prompt to reach the App");
      assert.equal((await app.admin("noop")).lastCreate?.agentPreset, "ptc");
      await app.push("assistant/message", answer("ok"));
      await app.push("turn/end", { turn: 1, reason: { kind: "completed" } });
      assert.equal((await result).result.stopReason, "end_turn");
    },
  );
});

describe("a message the App cannot be reached for", { timeout: 60_000 }, () => {
  const send = (bridge) =>
    bridge.request("session/prompt", { sessionId: "acp-1", prompt: [{ type: "text", text: "hi" }] });

  const notOpenedByUs = () =>
    fs.rmSync(path.join(home, ".local", "state", "dsh-acp", "app", "stdout.log"));

  it(
    "opened elsewhere while DSH is working: leaves the App alone and fails the prompt, to send again",
    { timeout: 15_000 },
    async () => {
      const app = await startApp();
      notOpenedByUs();
      const session = path.join(home, ".dsh", "sessions", "--work--", "session-busy");
      fs.mkdirSync(session, { recursive: true });
      fs.writeFileSync(path.join(session, "session.v4.jsonl"), "{}\n"); // written just now: a turn is running
      const bridge = startBridge();
      const done = await send(bridge);
      assert.equal(done.result, undefined);
      assert.match(done.error.message, /还在干活，天枢不去关它/);
      assert.match(done.error.message, /没有发到 DSH，可以直接重发/);
      assert.equal(bridge.text(), "");
      assert.equal(app.proc.exitCode, null, "the App is still running");
      assert.equal(app.proc.signalCode, null);
      await app.kill();
    },
  );

  it("opened elsewhere while DSH is idle: quits it and opens it again", { timeout: 30_000 }, async () => {
    const app = await startApp();
    notOpenedByUs();
    const bridge = startBridge();
    const done = await send(bridge);
    assert.equal(app.proc.signalCode, "SIGTERM", "the App was asked to quit");
    // `open` fails in the tests, so the reopening fails here; with the real App it is opened.
    assert.match(done.error.message, /没能打开 DSH App：no App to open in tests/);
    assert.doesNotMatch(done.error.message, /不是天枢打开的/);
  });

  it("does not take a `dsh` run in Node mode, or a command naming the App, for the App", { timeout: 15_000 }, async () => {
    const script = path.join(home, "dsh-cli.mjs");
    fs.writeFileSync(script, "setTimeout(() => {}, 60_000);\n");
    const cli = spawn(appExecutable(), ["--expose-internals", script], { stdio: "ignore" });
    const naming = spawn(process.execPath, [script, `${appDir}/Contents/MacOS/`], { stdio: "ignore" });
    procs.push(cli, naming);
    await new Promise((r) => setTimeout(r, 200));
    const bridge = startBridge();
    const done = await send(bridge);
    // Nothing that is the App is running: the bridge tries to open it (the fake path is no App, so that fails).
    assert.match(done.error.message, /没能打开 DSH App：no App to open in tests/);
  });

  it("opens the App without ELECTRON_RUN_AS_NODE or Tianshu's thread wiring", async () => {
    // Tianshu's server runs the bridge with them; the App opened with ELECTRON_RUN_AS_NODE runs as Node and exits.
    const bridge = startBridge({
      ELECTRON_RUN_AS_NODE: "1",
      T3CODE_THREAD_ID: "t-1",
      T3_ACP_MCP_AUTHORIZATION: "x",
    });
    const done = await send(bridge);
    assert.match(done.error.message, /没能打开 DSH App：no App to open in tests/);
    // The rest of the environment still reaches the App.
    assert.equal(
      fs.readFileSync(path.join(home, "open.env"), "utf8").trim(),
      "unset unset unset 100",
    );
  });
});

describe("skills", { timeout: 60_000 }, () => {
  const skill = (root, name, front) => {
    fs.mkdirSync(path.join(home, root, name), { recursive: true });
    fs.writeFileSync(
      path.join(home, root, name, "SKILL.md"),
      `---\nname: ${name}\n${front}\n---\n\nbody\n`,
    );
  };

  it("are offered as $name commands once a session is opened", { timeout: 15_000 }, async () => {
    skill(".dsh/skills", "brief", "description: 写一份案情简报\ndisable-model-invocation: true");
    skill(".dsh/skills", "plumbing", "description: worker only\nuser-invocable: false");
    skill(".agents/skills", "plumbing", "description: shadowed by the hidden one above");
    skill(".agents/skills", "notes", "description: >\n  folded\n  text");
    const bridge = startBridge();
    const created = await bridge.request("session/new", { cwd: home, mcpServers: [] });
    await until(() => bridge.commands.length > 0, "the skill commands");
    const offer = bridge.commands[0];
    assert.equal(offer.sessionId, created.result.sessionId);
    assert.deepEqual(offer.names, ["$brief", "$notes"]);
    assert.equal(offer.all[0].description, "写一份案情简报");
    assert.equal(offer.all[1].description, "folded text");
  });

  it("named as $name reach the App as /name; other $words stay", { timeout: 15_000 }, async () => {
    skill(".dsh/skills", "brief", "description: brief");
    const app = await startApp();
    const bridge = startBridge();
    const result = bridge.request("session/prompt", {
      sessionId: "acp-1",
      prompt: [{ type: "text", text: "$brief 这件事 costs $5, $unknown stays" }],
    });
    await until(async () => (await app.admin("noop")).lastPrompt, "the prompt to reach the App");
    const sent = (await app.admin("noop")).lastPrompt.find((b) => b.type === "text").text;
    assert.equal(sent, "/brief 这件事 costs $5, $unknown stays");
    await app.push("assistant/message", answer("ok"));
    await app.push("turn/end", { turn: 1, reason: { kind: "completed" } });
    assert.equal((await result).result.stopReason, "end_turn");
  });
});
