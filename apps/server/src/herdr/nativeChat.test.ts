// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeOS from "node:os";
import * as NodeSqlite from "node:sqlite";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { NativeChatIndex, readChatPage } from "./nativeChat.ts";
import { findOpencodeSession, readOpencodeConversation } from "./opencodeChat.ts";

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

it("reads agy, grok, and pi transcript formats cleanly", () => {
  const agyPage = readChatPage(
    { agent: "agy", cwd, target: { ...target, createdAt: time + 462 } },
    Buffer.from(
      [
        JSON.stringify({
          type: "USER_INPUT",
          created_at: "2026-09-10T10:14:59Z",
          content: "<USER_REQUEST>\n上一秒的旧消息\n</USER_REQUEST>",
        }),
        JSON.stringify({
          type: "USER_INPUT",
          created_at: timestamp,
          content: "<USER_REQUEST>\n检查状态\n</USER_REQUEST>",
        }),
        JSON.stringify({ type: "SYSTEM_MESSAGE", created_at: timestamp, content: "hidden" }),
        JSON.stringify({
          type: "PLANNER_RESPONSE",
          created_at: timestamp,
          thinking: "secret",
          tool_calls: [{ name: "read_file", args: {} }],
        }),
        JSON.stringify({
          type: "PLANNER_RESPONSE",
          created_at: timestamp,
          content: "状态正常",
        }),
      ].join("\n") + "\n",
    ),
    0,
  );
  expect(agyPage.messages?.map(({ role, text }) => [role, text])).toEqual([
    ["user", "检查状态"],
    ["tool", "read_file"],
    ["assistant", "状态正常"],
  ]);

  const grokPage = readChatPage(
    { agent: "grok", cwd, target },
    Buffer.from(
      [
        JSON.stringify({ type: "system", content: "hidden" }),
        JSON.stringify({ type: "user", content: "synthetic", synthetic_reason: "rules" }),
        JSON.stringify({ type: "user", content: "<user_query>\n查看文件\n</user_query>" }),
        JSON.stringify({ type: "reasoning", summary: [{ text: "secret" }] }),
        JSON.stringify({ type: "assistant", tool_calls: [{ name: "read_file" }] }),
        JSON.stringify({ type: "tool_result", content: "raw" }),
        JSON.stringify({ type: "assistant", content: "已完成" }),
      ].join("\n") + "\n",
    ),
    0,
  );
  expect(grokPage.messages?.map(({ role, text }) => [role, text])).toEqual([
    ["user", "查看文件"],
    ["tool", "read_file"],
    ["assistant", "已完成"],
  ]);

  const piPage = readChatPage(
    { agent: "pi", cwd, target },
    Buffer.from(
      [
        JSON.stringify({ type: "session", timestamp, id: "s1", cwd }),
        JSON.stringify({
          type: "message",
          timestamp,
          message: { role: "user", content: [{ type: "text", text: "你好" }] },
        }),
        JSON.stringify({
          type: "message",
          timestamp,
          message: {
            role: "assistant",
            content: [
              { type: "thinking", thinking: "secret" },
              { type: "toolCall", name: "bash" },
            ],
          },
        }),
        JSON.stringify({
          type: "message",
          timestamp,
          message: { role: "toolResult", content: [{ type: "text", text: "raw" }] },
        }),
        JSON.stringify({
          type: "message",
          timestamp,
          message: { role: "assistant", content: [{ type: "text", text: "完成" }] },
        }),
      ].join("\n") + "\n",
    ),
    0,
  );
  expect(piPage.messages?.map(({ role, text }) => [role, text])).toEqual([
    ["user", "你好"],
    ["tool", "bash"],
    ["assistant", "完成"],
  ]);
});

it.live("reads OpenCode v1 and v2 SQLite conversations read-only", () =>
  Effect.gen(function* () {
    const home = yield* Effect.acquireRelease(
      Effect.promise(async () =>
        NodeFSP.realpath(await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "ts-oc-chat-"))),
      ),
      (root) => Effect.promise(() => NodeFSP.rm(root, { recursive: true, force: true })),
    );
    const dbPath = NodePath.join(home, "opencode.db");
    const db = new NodeSqlite.DatabaseSync(dbPath);
    try {
      db.exec(`
        CREATE TABLE session (id TEXT, directory TEXT, parent_id TEXT, title TEXT, time_updated INTEGER, time_archived INTEGER);
        CREATE TABLE message (id TEXT, session_id TEXT, time_created INTEGER, time_updated INTEGER, data TEXT);
        CREATE TABLE part (id TEXT, message_id TEXT, session_id TEXT, data TEXT);
      `);
      db.prepare("INSERT INTO session VALUES (?, ?, NULL, ?, ?, NULL)").run(
        "ses_v1test",
        cwd,
        "Demo task",
        time + 1000,
      );
      db.prepare("INSERT INTO message VALUES (?, ?, ?, ?, ?)").run(
        "m1",
        "ses_v1test",
        time,
        time,
        JSON.stringify({ role: "user", time: { created: time } }),
      );
      db.prepare("INSERT INTO part VALUES (?, ?, ?, ?)").run(
        "p1",
        "m1",
        "ses_v1test",
        JSON.stringify({ type: "text", text: "检查一下" }),
      );
      db.prepare("INSERT INTO message VALUES (?, ?, ?, ?, ?)").run(
        "m2",
        "ses_v1test",
        time + 500,
        time + 500,
        JSON.stringify({ role: "assistant", time: { created: time + 500, completed: time + 600 } }),
      );
      db.prepare("INSERT INTO part VALUES (?, ?, ?, ?)").run(
        "p2",
        "m2",
        "ses_v1test",
        JSON.stringify({ type: "text", text: "已检查" }),
      );
    } finally {
      db.close();
    }
    expect(findOpencodeSession({ home, cwd, createdAt: time, title: "OC | Demo task" })).toBe(
      "ses_v1test",
    );
    expect(
      findOpencodeSession({ home, cwd, createdAt: time, claimedIds: new Set(["ses_v1test"]) }),
    ).toBeNull();
    const conv = readOpencodeConversation({
      home,
      sessionId: "ses_v1test",
      version: "ver1",
      fallbackTime: time,
    });
    expect(conv?.messages?.map(({ role, text }) => [role, text])).toEqual([
      ["user", "检查一下"],
      ["assistant", "已检查"],
    ]);

    const db2 = new NodeSqlite.DatabaseSync(dbPath);
    try {
      db2.exec(`
        CREATE TABLE session_v2 (id TEXT, directory TEXT, parent_id TEXT, title TEXT, time_updated INTEGER, time_archived INTEGER);
        CREATE TABLE session_message (id TEXT, session_id TEXT, type TEXT, seq INTEGER, time_created INTEGER, time_updated INTEGER, data TEXT);
      `);
      db2
        .prepare("INSERT INTO session_v2 VALUES (?, ?, NULL, ?, ?, NULL)")
        .run("ses_v2test", cwd, "V2 task", time + 2000);
      db2
        .prepare("INSERT INTO session_message VALUES (?, ?, ?, ?, ?, ?, ?)")
        .run(
          "u1",
          "ses_v2test",
          "user",
          1,
          time + 1000,
          time + 1000,
          JSON.stringify({ text: "你好 v2", time: { created: time + 1000 } }),
        );
      db2.prepare("INSERT INTO session_message VALUES (?, ?, ?, ?, ?, ?, ?)").run(
        "a1",
        "ses_v2test",
        "assistant",
        2,
        time + 1500,
        time + 1500,
        JSON.stringify({
          time: { created: time + 1500, completed: time + 1600 },
          content: [{ type: "text", text: "收到 v2" }],
        }),
      );
    } finally {
      db2.close();
    }
    const conv2 = readOpencodeConversation({
      home,
      sessionId: "ses_v2test",
      version: "ver2",
      fallbackTime: time,
    });
    expect(conv2?.messages?.map(({ role, text }) => [role, text])).toEqual([
      ["user", "你好 v2"],
      ["assistant", "收到 v2"],
    ]);
  }).pipe(Effect.scoped),
);
