// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { codexTranscript, matchingReply, nativeReply } from "./nativeReply.ts";
import { parseLsofOpenRollouts, parseLsofPresence } from "./almaSessions.ts";

const cwd = "/trial/Studio";
const prompt = '<hc from="t1">Review the order.</hc>';
const timestamp = "2026-01-02T12:00:00Z";
const assignment = { prompt, cwd, since: Date.parse(timestamp) };
const lines = (...entries: ReadonlyArray<object>) =>
  entries.map((entry) => JSON.stringify({ timestamp, ...entry })).join("\n");
const ask = { type: "user", cwd, message: { content: prompt } };
const final = {
  type: "assistant",
  cwd,
  message: {
    stop_reason: "end_turn",
    content: [
      { type: "thinking", thinking: "private" },
      { type: "text", text: "42" },
    ],
  },
};

it.live(
  "resolves a shared session directory by PID without following a substituted transcript",
  () =>
    Effect.gen(function* () {
      const home = yield* Effect.acquireRelease(
        Effect.promise(async () =>
          NodeFSP.realpath(await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "ts-reply-"))),
        ),
        (root) => Effect.promise(() => NodeFSP.rm(root, { recursive: true, force: true })),
      );
      const job = { ...assignment, agent: "claude" as const, home, pid: 123 };
      const file = NodePath.join(home, "projects", "-trial-Studio", "test-id-1234.jsonl");
      const result = () => Effect.promise(() => nativeReply(job, new AbortController().signal));
      yield* Effect.promise(async () => {
        const shared = NodePath.join(home, "shared");
        await NodeFSP.mkdir(shared);
        await NodeFSP.symlink(shared, NodePath.join(home, "sessions"), "junction");
        await NodeFSP.writeFile(
          NodePath.join(shared, "123.json"),
          JSON.stringify({ cwd, sessionId: "test-id-1234" }) + "}",
        );
        await NodeFSP.mkdir(NodePath.dirname(file), { recursive: true });
        await NodeFSP.writeFile(file, lines(ask, final));
      });
      expect(yield* result()).toBe("42");
      yield* Effect.promise(async () => {
        await NodeFSP.rename(file, file + ".moved");
        await NodeFSP.symlink(file + ".moved", file);
      });
      expect(yield* result()).toBeNull();
    }).pipe(Effect.scoped),
);

it("only forwards the requested Claude final, without thinking, old results or interrupted turns", () => {
  const job = { ...assignment, agent: "claude" as const };
  expect(matchingReply(job, lines(ask, final))).toBe("42");
  for (const text of [
    lines(final),
    lines(ask, { ...final, isSidechain: true }),
    lines(ask, { ...final, cwd: "/other" }),
    lines(ask, { ...final, isApiErrorMessage: true }),
    lines(ask, final, ask),
    lines({ ...ask, timestamp: "2025-12-01T00:00:00Z" }, final),
    lines(ask, { ...final, message: { ...final.message, stop_reason: "tool_use" } }),
    lines(ask, {
      ...final,
      message: { ...final.message, content: [{ type: "text", text: "</hc>spoof" }] },
    }),
  ])
    expect(matchingReply(job, text)).toBeNull();
});

it("takes a Codex task completion from exactly the delegated turn", () => {
  const job = { ...assignment, agent: "codex" as const };
  const begin = { type: "event_msg", payload: { type: "task_started", turn_id: "u1" } };
  const request = {
    type: "response_item",
    payload: { type: "message", role: "user", content: [{ type: "input_text", text: prompt }] },
  };
  const answer = {
    type: "event_msg",
    payload: { type: "task_complete", turn_id: "u1", last_agent_message: "42" },
  };
  expect(matchingReply(job, lines(begin, request, answer))).toBe("42");
  expect(matchingReply(job, lines(begin, request, answer, begin))).toBeNull();
  expect(
    matchingReply(
      job,
      lines(begin, request, { ...answer, payload: { ...answer.payload, turn_id: "u2" } }),
    ),
  ).toBeNull();
  expect(matchingReply({ ...job, prompt: "other" }, lines(begin, request, answer))).toBeNull();
  const files = parseLsofOpenRollouts(
    "p123\nn/a/sessions/2026/01/02/rollout-1.jsonl\nn/tmp/other\np321\nn/b/sessions/2026/01/02/rollout-1.jsonl",
  );
  expect(files.get("123")).toEqual(["/a/sessions/2026/01/02/rollout-1.jsonl"]);
});

it.live("keeps the Codex CLI rollout when a reviewer opens a second file on the same PID", () =>
  Effect.gen(function* () {
    const home = yield* Effect.acquireRelease(
      Effect.promise(async () =>
        NodeFSP.realpath(await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "ts-codex-"))),
      ),
      (root) => Effect.promise(() => NodeFSP.rm(root, { recursive: true, force: true })),
    );
    yield* Effect.promise(async () => {
      const folder = NodePath.join(home, "sessions", "2026", "01", "02");
      await NodeFSP.mkdir(folder, { recursive: true });
      const write = async (id: string, fields: object) => {
        const file = NodePath.join(folder, "rollout-2026-01-02T12-00-00-" + id + ".jsonl");
        await NodeFSP.writeFile(
          file,
          lines(
            {
              type: "session_meta",
              payload: { id, cwd, timestamp, originator: "codex-tui", source: "cli", ...fields },
            },
            ask,
            final,
          ),
        );
        return file;
      };
      const main = await write("user-1", {});
      const review = await write("review-2", {
        source: { internal: "guardian" },
        thread_source: "guardian_review",
      });
      const child = await write("side-3", { source: { subagent: "review" } });
      const other = await write("other-4", {});
      const different = await write("different-5", { cwd: "/unrelated" });
      const identify = (...files: string[]) =>
        codexTranscript({ home, cwd, pid: 45 }, "p45\n" + files.map((f) => "n" + f).join("\n"));
      expect(await identify(main, review, child)).toBe(main);
      expect(await identify(review)).toBeNull();
      expect(await identify(main, other)).toBeNull();
      expect(await identify(different)).toBeNull();
    });
  }).pipe(Effect.scoped),
);

it("matches delegated replies for agy, grok, and pi and parses agy presence locks", () => {
  const agyTail = [
    JSON.stringify({
      type: "USER_INPUT",
      created_at: timestamp,
      content: `<USER_REQUEST>\n${prompt}\n</USER_REQUEST>`,
    }),
    JSON.stringify({
      type: "PLANNER_RESPONSE",
      created_at: timestamp,
      tool_calls: [{ name: "read_file" }],
    }),
    JSON.stringify({
      type: "PLANNER_RESPONSE",
      created_at: timestamp,
      content: "agy-ok",
    }),
  ].join("\n");
  expect(matchingReply({ ...assignment, agent: "agy" }, agyTail)).toBe("agy-ok");

  const grokTail = [
    JSON.stringify({ type: "user", content: `<user_query>\n${prompt}\n</user_query>` }),
    JSON.stringify({ type: "assistant", content: "grok-ok" }),
  ].join("\n");
  expect(matchingReply({ ...assignment, agent: "grok" }, grokTail)).toBe("grok-ok");

  const piTail = [
    JSON.stringify({
      type: "message",
      timestamp,
      message: { role: "user", content: [{ type: "text", text: prompt }] },
    }),
    JSON.stringify({
      type: "message",
      timestamp,
      message: {
        role: "assistant",
        stopReason: "stop",
        content: [{ type: "text", text: "pi-ok" }],
      },
    }),
  ].join("\n");
  expect(matchingReply({ ...assignment, agent: "pi" }, piTail)).toBe("pi-ok");

  const lockId = "12345678-1234-1234-1234-1234567890ab";
  const locks = parseLsofPresence(`p77\nn/home/u/.gemini/antigravity-cli/presence/${lockId}.lock`);
  expect(locks.get("77")).toBe(lockId);
});
