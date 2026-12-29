// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeOS from "node:os";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { NativeChatIndex, readChatPage } from "./nativeChat.ts";

const cwd = "/demo/Studio";
const timestamp = "2026-09-10T10:15:00Z";
const time = Date.parse(timestamp);
const target = { coreId: "alpha", address: "t1", createdAt: time };
const claude = { agent: "claude" as const, cwd, target };
const rows = (...values: object[]) =>
  Buffer.from(values.map((r) => JSON.stringify({ timestamp, cwd, ...r }) + "\n").join(""));
const human = { type: "user", message: { content: "你好" } };
const assistant = {
  type: "assistant",
  message: {
    content: [
      { type: "thinking", thinking: "private" },
      { type: "text", text: "收到" },
    ],
  },
};

it("keeps only visible Claude messages, tool names and Core attribution", () => {
  const page = readChatPage(
    claude,
    rows(
      { ...human, timestamp: "2020-01-01T00:00:00Z" },
      { ...assistant, cwd: "/other" },
      { ...human, isMeta: true },
      { ...human, isSidechain: true },
      { ...human, message: { content: "<system-reminder>private</system-reminder>你好" } },
      {
        type: "assistant",
        message: { content: [{ type: "tool_use", name: "Read", input: { body: "private" } }] },
      },
      { type: "user", message: { content: [{ type: "tool_result", content: "private" }] } },
      assistant,
      { type: "user", message: { content: '<hc from="t2">交付完成</hc>' } },
    ),
    0,
  );
  expect(page.messages?.map(({ role, text, from }) => [role, text, from])).toEqual([
    ["user", "你好", undefined],
    ["tool", "Read", undefined],
    ["assistant", "收到", undefined],
    ["user", "交付完成", "t2"],
  ]);
  expect(page.before).toBeNull();
});

it("filters Codex instructions, duplicate event summaries, approvals and raw tool IO", () => {
  const codex = { ...claude, agent: "codex" as const };
  const item = (payload: object) => ({ type: "response_item", payload });
  const say = (role: string, text: string) =>
    item({
      type: "message",
      role,
      content: [{ type: role === "assistant" ? "output_text" : "input_text", text }],
    });
  const data = rows(
    say("developer", "hidden"),
    say("user", "# AGENTS.md instructions for ..."),
    say("user", "<environment_context>hidden</environment_context>"),
    say("user", "确认🎁"),
    item({ type: "function_call", name: "exec_command", arguments: "private" }),
    item({ type: "function_call_output", output: "private" }),
    say("assistant", '{"risk_level":"high","outcome":"deny"}'),
    say("assistant", "完成<oai-mem-citation>private</oai-mem-citation>"),
    { type: "event_msg", payload: { type: "agent_message", message: "完成" } },
    say("user", "unfinished"),
  );
  const page = readChatPage(codex, data.subarray(0, -1), 0);
  expect(page.messages?.map((m) => m.text)).toEqual(["确认🎁", "exec_command", "完成"]);
});

it("pages backwards with multibyte messages, without duplicating the boundary", () => {
  const data = rows(
    ...Array.from({ length: 280 }, (_, i) => ({ ...human, message: { content: "消息" + i } })),
  );
  const first = readChatPage(claude, data, 0);
  expect(first.messages).toHaveLength(120);
  const next = readChatPage(claude, data.subarray(0, first.before!), 0);
  const head = readChatPage(claude, data.subarray(0, next.before!), 0);
  expect(head.before).toBeNull();
  expect(
    [...(head.messages ?? []), ...(next.messages ?? []), ...(first.messages ?? [])].map(
      (m) => m.text,
    ),
  ).toEqual(Array.from({ length: 280 }, (_, i) => "消息" + i));
});

it.live(
  "pins completed native history to one Core, PID, creation time and original regular file",
  () =>
    Effect.gen(function* () {
      const home = yield* Effect.acquireRelease(
        Effect.promise(async () =>
          NodeFSP.realpath(await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "ts-chat-log-"))),
        ),
        (root) => Effect.promise(() => NodeFSP.rm(root, { recursive: true, force: true })),
      );
      const file = NodePath.join(home, "projects", "-demo-Studio", "test-id-4567.jsonl");
      const source = { ...claude, home, pid: 415, turn: 0, finished: false };
      const history = new NativeChatIndex();
      const load = (overrides: Partial<typeof source> = {}, revision?: string) =>
        Effect.promise((signal) =>
          history.read(
            { ...source, ...overrides },
            { screen: false, ...(revision ? { revision } : {}) },
            signal,
          ),
        );
      yield* Effect.promise(async () => {
        await NodeFSP.mkdir(NodePath.join(home, "sessions"));
        await NodeFSP.mkdir(NodePath.dirname(file), { recursive: true });
        await NodeFSP.writeFile(
          NodePath.join(home, "sessions", "415.json"),
          JSON.stringify({ sessionId: "test-id-4567", cwd }),
        );
        await NodeFSP.writeFile(file, rows(human));
      });
      const first = yield* load();
      expect(first?.messages?.[0]?.text).toBe("你好");
      expect((yield* load({}, first!.revision))?.messages).toBeUndefined();
      yield* Effect.promise(() => NodeFSP.appendFile(file, rows(assistant)));
      expect((yield* load({ turn: 1 }, first!.revision))?.messages?.[1]?.text).toBe("收到");
      expect((yield* load({ finished: true }))?.messages).toHaveLength(2);
      expect(yield* load({ pid: 416 })).toBeUndefined();
      expect(
        yield* load({ target: { ...target, coreId: "beta" }, finished: true }),
      ).toBeUndefined();
      expect(
        yield* load({ target: { ...target, createdAt: time + 1 }, finished: true }),
      ).toBeUndefined();
      yield* Effect.promise(async () => {
        await NodeFSP.rename(file, file + ".moved");
        await NodeFSP.symlink(file + ".moved", file);
      });
      expect(yield* load({ finished: true })).toBeUndefined();
    }).pipe(Effect.scoped),
);
