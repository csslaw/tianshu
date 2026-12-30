import { describe, expect, it } from "@effect/vitest";
import { ProviderInstanceId } from "@t3tools/contracts";
import type { DirectEvent } from "../client.ts";
import { fields, type Fields } from "../value.ts";
import { dshClient } from "./client.ts";
import { launchInfo } from "./host.ts";
import type { Connection } from "./link.ts";

const sessionId = "session-fixture";
const signal = new AbortController().signal;
const input = {
  cwd: "/project",
  signal,
  message: {
    id: "msg",
    text: "hello",
    files: [],
    selection: { instanceId: ProviderInstanceId.make("dsh"), model: "p/model" },
  },
};
const record = (seq: number, type: string, data: Fields) => ({
  type: "event",
  event: { seq, type, data },
});
const admission = (id: unknown) =>
  record(11, "agent/inbox/spliced", {
    inserted: [{ id: "mine", source: { rpcId: id } }],
    target: "next-turn",
  });
const start = record(12, "turn/start", { turn: 2 });
const end = record(15, "turn/end", { turn: 2, reason: { kind: "completed" } });
const answer = record(14, "assistant/message", {
  turn: 2,
  step: 1,
  message: { content: [{ type: "text", text: "complete" }] },
});
function fixture(mode: "disconnect" | "queued" | "question") {
  const seen: string[] = [];
  const requests: Fields[] = [];
  const prompts = Promise.withResolvers<void>();
  const ended = Promise.withResolvers<void>();
  const events: DirectEvent[] = [];
  let emit = (item: Fields) => {
    void item;
  };
  let opened = 0;
  let requestId: unknown;
  const connection: Connection = {
    async follow(_spec, _signal, receive) {
      emit = receive;
      const records = ++opened > 1 ? [admission(requestId), start, answer, end] : [];
      return {
        opening: Promise.resolve({ cursor: opened === 1 ? 10 : 15, records }),
        ended: ended.promise,
        close: () => {},
      };
    },
    async call(method, args) {
      seen.push(method);
      const request = fields(args.request);
      switch (method) {
        case "models/catalog":
          return { groups: [{ id: "p", models: [{ id: "model", name: "One" }] }] };
        case "agentPresets/list":
          return {
            presets: [
              { id: "standard", isDefault: true },
              { id: "bad", broken: true },
            ],
          };
        case "workspace/create":
          return { workspace: { workspaceId: "work" } };
        case "session/create":
          return { sessionId };
        case "session/selectModel":
          return {};
        case "fileUploads/upload":
          return { receiptId: "confirmed", file: { bytes: 4 } };
        case "session/prompt": {
          requestId = request.requestId;
          requests.push(request);
          emit(admission(requestId));
          if (mode !== "queued") emit(start);
          if (mode === "disconnect") {
            emit({
              type: "assistant-stream",
              frame: { type: "start", attemptId: "step", turn: 2, step: 1 },
            });
            emit({
              type: "assistant-stream",
              frame: {
                type: "chunk",
                attemptId: "step",
                chunk: { type: "text-delta", text: "com" },
              },
            });
            ended.resolve();
          }
          if (mode === "question")
            emit(
              record(13, "tool/call", {
                turn: 2,
                name: "ask_user_question",
                callId: "ask",
                arguments: JSON.stringify({
                  questions: [{ id: "q", question: "Answer?", options: [{ label: "A" }] }],
                }),
              }),
            );
          prompts.resolve();
          return { accepted: true };
        }
        case "session/updateQueue":
          requests.push(request);
          return {};
        case "userQuestions/answer":
          requests.push(args);
          emit(answer);
          emit(end);
          return { accepted: true };
        default:
          throw new Error("Unexpected request " + method);
      }
    },
    dispose: () => {},
  };
  const client = dshClient(
    { home: "/empty-fixture", env: {}, config: { binaryPath: "" } },
    connection,
  );
  return {
    client,
    seen,
    requests,
    events,
    prompted: prompts.promise,
    emit: (e: DirectEvent) => {
      events.push(e);
    },
  };
}

describe("DSH native client", () => {
  it("accepts only the loopback launch produced by the host", () => {
    expect(launchInfo("http://127.0.0.1:7443/?token=fixture-value")).toMatchObject({
      origin: "http://127.0.0.1:7443",
    });
    expect(launchInfo("http://127.0.0.1.example.org:7000/?token=fixture-value")).toBeUndefined();
  });
  it("recovers the original step after a disconnect and does not repeat uploads or messages", async () => {
    const { client, seen, requests, events, emit } = fixture("disconnect");
    await client.run({
      ...input,
      message: {
        ...input.message,
        files: [{ name: "a.txt", mime: "text/plain", bytes: new Uint8Array(4) }],
      },
      emit,
    });
    expect(requests).toEqual([
      expect.objectContaining({
        mode: "queue",
        content: [
          { type: "text", text: "hello" },
          { type: "file", receiptId: "confirmed" },
        ],
      }),
    ]);
    expect(seen.filter((k) => k === "fileUploads/upload")).toHaveLength(1);
    const blocks = events.flatMap((e) => (e.kind === "assistant" ? [e] : []));
    expect(blocks.map((b) => b.text)).toEqual(["com", "complete"]);
    expect(blocks[0]?.id).toEqual(blocks[1]?.id);
    expect(events.filter((e) => e.kind === "started")).toHaveLength(1);
    expect(events.at(-1)).toEqual({ kind: "end", status: "completed" });
  });
  it("removes only its own queued item when another turn is still active", async () => {
    const { client, seen, requests, events, prompted, emit } = fixture("queued");
    const run = client.run({ ...input, sessionId, emit });
    await prompted;
    await client.interrupt(signal);
    await run;
    expect(seen).not.toContain("session/create");
    expect(seen).not.toContain("session/cancel");
    expect(requests.at(-1)).toEqual({ sessionId, itemId: "mine", action: { kind: "remove" } });
    expect(events.at(-1)).toEqual({ kind: "end", status: "interrupted" });
  });
  it("resolves questions by call ID on the same agent", async () => {
    const { client, events, requests, emit, prompted } = fixture("question");
    const run = client.run({ ...input, sessionId, emit });
    await prompted;
    expect(events.at(-1)).toMatchObject({ kind: "question", id: "ask" });
    await client.answer!("ask", undefined, { q: ["A", "detail"] }, signal);
    await run;
    expect(requests.at(-1)).toEqual({
      agentId: sessionId,
      callId: "ask",
      answer: { answers: [{ id: "q", selected: ["A"], custom: "detail" }] },
    });
  });
  it("maps runtimeMode to permissionPresets/set after session/follow activates", async () => {
    const calls: { method: string; args: Fields }[] = [];
    let emit = (item: Fields) => {
      void item;
    };
    const ended = Promise.withResolvers<void>();
    const connection: Connection = {
      async follow(_spec, _signal, receive) {
        emit = receive;
        return {
          opening: Promise.resolve({
            cursor: 10,
            records: [],
            projections: { values: { permissions: { currentValue: "workspace-write" } } },
          }),
          ended: ended.promise,
          close: () => {},
        };
      },
      async call(method, args) {
        calls.push({ method, args });
        if (method === "models/catalog")
          return { groups: [{ id: "p", models: [{ id: "model", name: "One" }] }] };
        if (method === "agentPresets/list") return { presets: [{ id: "ptc", isDefault: true }] };
        if (method === "permissionPresets/set")
          return { currentValue: fields(args.request).preset };
        if (method === "session/selectModel") return {};
        if (method === "session/prompt") {
          const rpcId = fields(args.request).requestId;
          emit(admission(rpcId));
          emit(start);
          emit(end);
          return { accepted: true };
        }
        throw new Error("Unexpected " + method);
      },
      dispose: () => {},
    };
    const client = dshClient(
      { home: "/empty-fixture", env: {}, config: { binaryPath: "" } },
      connection,
    );
    await client.run({ ...input, sessionId, runtimeMode: "full-access", emit: () => {} });
    expect(calls.find((c) => c.method === "permissionPresets/set")?.args).toEqual({
      request: { sessionId, preset: "danger-full-access" },
    });
  });
  it("bridges approval/request over $events, forwards unrelated events as next, and settles on cancel", async () => {
    const events: DirectEvent[] = [];
    const replies: { eventId: string; outcome: Fields }[] = [];
    let receiveRemote = (
      frame: Fields,
      stream: {
        answer: (eventId: string, outcome: Fields, signal: AbortSignal) => Promise<void>;
        close: () => void;
      },
    ) => {
      void frame;
      void stream;
    };
    let emit = (item: Fields) => {
      void item;
    };
    const asked = Promise.withResolvers<void>();
    const settled = Promise.withResolvers<void>();
    const ended = Promise.withResolvers<void>();
    const streamHandle = {
      async answer(eventId: string, outcome: Fields) {
        replies.push({ eventId, outcome });
      },
      close: () => {},
    };
    const connection: Connection = {
      async follow(_spec, _signal, receive) {
        emit = receive;
        return {
          opening: Promise.resolve({ cursor: 10, records: [] }),
          ended: ended.promise,
          close: () => {},
        };
      },
      async events(_signal, receive) {
        receiveRemote = receive;
        return streamHandle;
      },
      async call(method, args) {
        if (method === "models/catalog")
          return { groups: [{ id: "p", models: [{ id: "model", name: "One" }] }] };
        if (method === "agentPresets/list") return { presets: [{ id: "ptc", isDefault: true }] };
        if (method === "session/selectModel") return {};
        if (method === "session/prompt") {
          emit(admission(fields(args.request).requestId));
          emit(start);
          receiveRemote(
            {
              type: "waterfall",
              event: "user-questions/request",
              eventId: "uq-1",
              agentId: sessionId,
              request: {},
            },
            streamHandle,
          );
          receiveRemote(
            {
              type: "waterfall",
              event: "approval/request",
              eventId: "ap-1",
              agentId: sessionId,
              request: { toolName: "bash", reason: "Escalate" },
            },
            streamHandle,
          );
          receiveRemote(
            {
              type: "waterfall",
              event: "approval/request",
              eventId: "ap-2",
              agentId: sessionId,
              request: { toolName: "bash", reason: "Later cancelled" },
            },
            streamHandle,
          );
          asked.resolve();
          return { accepted: true };
        }
        throw new Error("Unexpected " + method);
      },
      dispose: () => {},
    };
    const client = dshClient(
      { home: "/empty-fixture", env: {}, config: { binaryPath: "" } },
      connection,
    );
    const run = client.run({
      ...input,
      sessionId,
      emit: (e) => {
        events.push(e);
        if (e.kind === "settled" && e.id === "approval:ap-2") settled.resolve();
      },
    });
    await asked.promise;
    expect(events).toContainEqual(
      expect.objectContaining({
        kind: "approval",
        id: "approval:ap-1",
        title: "bash",
        description: "Escalate",
      }),
    );
    await client.answer!("approval:ap-1", "accept", undefined, signal);
    receiveRemote({ type: "cancel", eventId: "ap-2" }, streamHandle);
    await settled.promise;
    emit(end);
    await run;
    expect(replies).toEqual([
      { eventId: "uq-1", outcome: { kind: "next" } },
      { eventId: "ap-1", outcome: { kind: "result", value: "allowed-once" } },
    ]);
    expect(events).toContainEqual({ kind: "settled", id: "approval:ap-2" });
  });
  it("forwards turn/end error messages and contextPressure/usage events", async () => {
    const events: DirectEvent[] = [];
    let emit = (item: Fields) => {
      void item;
    };
    const ended = Promise.withResolvers<void>();
    const connection: Connection = {
      async follow(_spec, _signal, receive) {
        emit = receive;
        return {
          opening: Promise.resolve({
            cursor: 10,
            records: [],
            projections: {
              values: { contextPressure: { surfaceTokens: 12000, contextWindow: 512000 } },
            },
          }),
          ended: ended.promise,
          close: () => {},
        };
      },
      async call(method, args) {
        if (method === "models/catalog")
          return { groups: [{ id: "p", models: [{ id: "model", name: "One" }] }] };
        if (method === "agentPresets/list") return { presets: [{ id: "ptc", isDefault: true }] };
        if (method === "session/selectModel") return {};
        if (method === "session/prompt") {
          emit(admission(fields(args.request).requestId));
          emit(start);
          emit(
            record(13, "assistant/message", {
              turn: 2,
              step: 1,
              usage: { inputTokens: 2000, cacheReadTokens: 15000 },
              message: { content: [{ type: "text", text: "partial" }] },
            }),
          );
          emit(
            record(14, "turn/end", {
              turn: 2,
              reason: { kind: "error", error: { message: "Upstream 400" } },
            }),
          );
          return { accepted: true };
        }
        throw new Error("Unexpected " + method);
      },
      dispose: () => {},
    };
    const client = dshClient(
      { home: "/empty-fixture", env: {}, config: { binaryPath: "" } },
      connection,
    );
    await client.run({ ...input, sessionId, emit: (e) => events.push(e) });
    expect(events).toContainEqual({ kind: "context", used: 12000, window: 512000 });
    expect(events).toContainEqual({ kind: "context", used: 17000, window: 512000 });
    expect(events.at(-1)).toEqual({ kind: "end", status: "failed", reason: "Upstream 400" });
  });
  it("steers into an active goal turn, cancels it on interrupt, and captures autonomous goal rounds via next()", async () => {
    const events: DirectEvent[] = [];
    const seen: { method: string; args: Fields }[] = [];
    const prompted = Promise.withResolvers<void>();
    const ended = Promise.withResolvers<void>();
    let emit = (item: Fields) => {
      void item;
    };
    let followCount = 0;
    const connection: Connection = {
      async follow(_spec, _signal, receive) {
        emit = receive;
        followCount++;
        if (followCount === 1) {
          return {
            opening: Promise.resolve({
              cursor: 20,
              records: [],
              projections: {
                values: {
                  turnBoundary: { openTurnStartSeq: 18, lastTurn: 3 },
                  goal: { current: { goal: { phase: "active" } } },
                },
              },
            }),
            ended: ended.promise,
            close: () => {},
          };
        }
        return {
          opening: Promise.resolve({
            cursor: 26,
            records: [
              record(24, "turn/start", { turn: 4 }),
              record(25, "assistant/message", {
                turn: 4,
                step: 1,
                message: { content: [{ type: "text", text: "goal progress" }] },
              }),
              record(26, "turn/end", { turn: 4, reason: { kind: "completed" } }),
            ],
            projections: {
              values: {
                goal: { current: { goal: { phase: "active" } } },
              },
            },
          }),
          ended: ended.promise,
          close: () => {},
        };
      },
      async call(method, args) {
        seen.push({ method, args });
        if (method === "models/catalog")
          return { groups: [{ id: "p", models: [{ id: "model", name: "One" }] }] };
        if (method === "agentPresets/list") return { presets: [{ id: "ptc", isDefault: true }] };
        if (method === "session/selectModel") return {};
        if (method === "session/prompt") {
          const req = fields(args.request);
          emit(
            record(21, "agent/inbox/spliced", {
              inserted: [{ id: "steered-1", source: { rpcId: req.requestId } }],
              target: "next-step",
            }),
          );
          prompted.resolve();
          return { accepted: true };
        }
        if (method === "session/updateQueue") return {};
        if (method === "session/cancel") {
          emit(record(22, "turn/end", { turn: 3, reason: { kind: "aborted" } }));
          return { accepted: true };
        }
        throw new Error("Unexpected " + method);
      },
      dispose: () => {},
    };
    const client = dshClient(
      { home: "/empty-fixture", env: {}, config: { binaryPath: "" } },
      connection,
    );
    const run = client.run({ ...input, sessionId, emit: (e) => events.push(e) });
    await prompted.promise;
    await client.interrupt(signal);
    await run;
    expect(fields(seen.find((c) => c.method === "session/prompt")?.args.request).mode).toBe(
      "steer",
    );
    expect(seen.some((c) => c.method === "session/cancel")).toBe(true);
    expect(events.at(-1)).toEqual({ kind: "end", status: "interrupted" });
    const nextEvents = await client.next!(signal);
    expect(nextEvents).toContainEqual(
      expect.objectContaining({ kind: "assistant", text: "goal progress" }),
    );
    expect(nextEvents.at(-1)).toEqual({ kind: "end", status: "completed" });
  });
});
