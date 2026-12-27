/**
 * agy-acp-skills against a fake `agy` that answers its first request with the arguments it was started with.
 * Run with: node --test bridges/agy-acp-skills.test.mjs
 */
import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";
import * as NodeURL from "node:url";

const HERE = NodePath.dirname(NodeURL.fileURLToPath(import.meta.url));
const BRIDGE = NodePath.join(HERE, "agy-acp-skills");

let dir;
let fakeAgy;

NodeTest.before(() => {
  dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "agy-acp-skills-"));
  const script = NodePath.join(dir, "fake-agy.mjs");
  NodeFS.writeFileSync(
    script,
    `process.stdin.once("data", () => {
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { argv: process.argv.slice(2) } }) + "\\n");
});\n`,
  );
  fakeAgy = NodePath.join(dir, "agy");
  NodeFS.writeFileSync(fakeAgy, `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`, {
    mode: 0o755,
  });
});

NodeTest.after(() => NodeFS.rmSync(dir, { recursive: true, force: true }));

/** Start the wrapper with these arguments, send one request, and return the arguments the fake agy saw. */
function argvSeenByAgy(args, env = {}) {
  return new Promise((resolve, reject) => {
    const child = NodeChildProcess.spawn(BRIDGE, args, {
      env: { ...process.env, HOME: dir, AGY_BIN: fakeAgy, AGY_ACP_ARGS: "", ...env },
      stdio: ["pipe", "pipe", "ignore"],
    });
    let out = "";
    child.stdout.on("data", (chunk) => {
      out += chunk;
      const line = out.split("\n").find((l) => l.includes('"argv"'));
      if (line) {
        child.kill();
        resolve(JSON.parse(line).result.argv);
      }
    });
    child.on("error", reject);
    child.stdin.write('{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}\n');
  });
}

// A wrapper that never answers fails by the test's own timeout.
NodeTest.describe("agy-acp-skills", { timeout: 20_000 }, () => {
  NodeTest.it("starts `agy acp` and nothing else when it is given nothing", async () => {
    NodeAssert.deepEqual(await argvSeenByAgy([]), ["acp"]);
  });

  NodeTest.it("hands on the arguments it is given, after `acp`, each one whole", async () => {
    NodeAssert.deepEqual(
      await argvSeenByAgy([
        "--app-data-dir",
        "probe 1",
        "--dangerously-skip-permissions",
        'it\'s "quoted"',
      ]),
      ["acp", "--app-data-dir", "probe 1", "--dangerously-skip-permissions", 'it\'s "quoted"'],
    );
  });

  NodeTest.it("puts its AGY_ACP_ARGS before the arguments it is given", async () => {
    NodeAssert.deepEqual(
      await argvSeenByAgy(["--app-data-dir", "p"], { AGY_ACP_ARGS: "--model m" }),
      ["acp", "--model", "m", "--app-data-dir", "p"],
    );
  });

  let nextScenario = 0;

  /** Run a custom fake agy script through the bridge and collect JSON-RPC lines matching expected ids. */
  function runScenario(scriptBody, requests) {
    const scenarioId = ++nextScenario;
    const scenarioScript = NodePath.join(dir, `scenario-${scenarioId}.mjs`);
    const scenarioBin = NodePath.join(dir, `scenario-${scenarioId}.sh`);
    NodeFS.writeFileSync(scenarioScript, scriptBody);
    NodeFS.writeFileSync(
      scenarioBin,
      `#!/bin/sh\nexec "${process.execPath}" "${scenarioScript}" "$@"\n`,
      { mode: 0o755 },
    );
    return new Promise((resolve, reject) => {
      const child = NodeChildProcess.spawn(BRIDGE, [], {
        env: { ...process.env, HOME: dir, AGY_BIN: scenarioBin, AGY_ACP_ARGS: "" },
        stdio: ["pipe", "pipe", "ignore"],
      });
      const responses = new Map();
      let buf = "";
      child.stdout.on("data", (chunk) => {
        buf += chunk;
        let idx;
        while ((idx = buf.indexOf("\n")) !== -1) {
          const line = buf.slice(0, idx).trim();
          buf = buf.slice(idx + 1);
          if (!line) continue;
          const msg = JSON.parse(line);
          if ("id" in msg) responses.set(msg.id, msg);
        }
        if (requests.every((r) => responses.has(r.id))) {
          child.kill();
          resolve(requests.map((r) => responses.get(r.id)));
        }
      });
      child.on("error", reject);
      for (const req of requests) {
        child.stdin.write(JSON.stringify(req) + "\n");
      }
    });
  }

  NodeTest.it("passes through a healthy session/load with model catalog", async () => {
    const [res] = await runScenario(
      `process.stdin.once("data", () => {
        process.stdout.write(JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          result: { configOptions: [{ id: "model", type: "select", options: [{ value: "gemini-4-neon" }] }] }
        }) + "\\n");
      });`,
      [{ jsonrpc: "2.0", id: 1, method: "session/load", params: { sessionId: "s1" } }],
    );
    NodeAssert.equal(res.error, undefined);
    NodeAssert.equal(res.result.configOptions[0].id, "model");
  });

  NodeTest.it("rejects a degraded session/load without model catalog", async () => {
    const results = [
      { modes: {} },
      { configOptions: [{ id: "effort", type: "select", options: [{ value: "high" }] }] },
      { configOptions: [{ id: "model", type: "select", options: [] }] },
      { models: { currentModelId: "default", availableModels: [] } },
    ];
    const replies = await runScenario(
      `import { createInterface } from "node:readline";
      const results = ${JSON.stringify(results)};
      createInterface({ input: process.stdin }).on("line", (line) => {
        const { id } = JSON.parse(line);
        process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result: results[id - 1] }) + "\\n");
      });`,
      results.map((_, i) => ({
        jsonrpc: "2.0",
        id: i + 1,
        method: "session/load",
        params: { sessionId: "s1" },
      })),
    );
    for (const response of replies) {
      NodeAssert.equal(response.error?.code, -32000);
      NodeAssert.match(response.error.message, /failed to load available models/i);
    }
  });

  NodeTest.it("converts agy warning executor error replies into JSON-RPC errors", async () => {
    const [res] = await runScenario(
      `process.stdin.once("data", () => {
        process.stdout.write(JSON.stringify({
          jsonrpc: "2.0",
          method: "session/update",
          params: { sessionId: "s1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "\\n⚠ failed to construct executor: unknown model key MODEL_PLACEHOLDER_M537: model not found\\n" } } }
        }) + "\\n");
        process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { stopReason: "end_turn" } }) + "\\n");
      });`,
      [
        {
          jsonrpc: "2.0",
          id: 1,
          method: "session/prompt",
          params: { sessionId: "s1", prompt: [] },
        },
      ],
    );
    NodeAssert.equal(res.error.code, -32000);
    NodeAssert.match(res.error.message, /MODEL_PLACEHOLDER_M537/);
  });

  NodeTest.it("leaves ordinary warning-prefixed assistant replies intact", async () => {
    const [res] = await runScenario(
      `process.stdin.once("data", () => {
        process.stdout.write(JSON.stringify({
          jsonrpc: "2.0",
          method: "session/update",
          params: { sessionId: "s1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "⚠ 注意：明天 10 点开会" } } }
        }) + "\\n");
        process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { stopReason: "end_turn" } }) + "\\n");
      });`,
      [
        {
          jsonrpc: "2.0",
          id: 1,
          method: "session/prompt",
          params: { sessionId: "s1", prompt: [] },
        },
      ],
    );
    NodeAssert.equal(res.error, undefined);
    NodeAssert.equal(res.result.stopReason, "end_turn");
  });
});
