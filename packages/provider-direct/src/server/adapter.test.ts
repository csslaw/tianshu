import { describe, it, expect } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  MessageId,
  NodeId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  RunAttemptId,
  RunId,
  ThreadId,
  type OrchestrationV2ProviderThread,
} from "@t3tools/contracts";
import * as Host from "@t3tools/provider-testing/TestProviderHost";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as Continuations from "@t3tools/provider-core/server/ProviderContinuationRequests";
import * as Ids from "@t3tools/provider-core/server/IdAllocator";
import * as A from "@t3tools/provider-core/server/ProviderAdapter";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as Queue from "effect/Queue";
import { makeDirectAdapter } from "./adapter.ts";
import type { DirectClient, DirectEvent } from "./client.ts";
import { DirectError } from "./value.ts";

const layer = Layer.mergeAll(
  NodeServices.layer,
  McpProviderSessions.layer,
  Ids.layer,
  Continuations.layer,
  Host.layer().pipe(Layer.provide(NodeServices.layer)),
);
const instanceId = ProviderInstanceId.make("existing-instance");
const driver = ProviderDriverKind.make("fastctx");
const threadId = ThreadId.make("thread-native");
const modelSelection = { instanceId, model: "default" };
const runtimePolicy = A.ProviderAdapterV2RuntimePolicy.make({
  runtimeMode: "full-access",
  interactionMode: "default",
  cwd: "/workspace",
});

const harness = Effect.fnUntraced(function* (client: Partial<DirectClient>) {
  const adapter = yield* makeDirectAdapter(driver, instanceId, () => ({
    catalog: async () => ({ models: [] }),
    list: async () => [],
    history: async () => [],
    run: async () => {
      throw new DirectError({ reason: "missing" });
    },
    interrupt: async () => {},
    ...client,
  }));
  const runtime = yield* adapter.openSession({
    providerSessionId: ProviderSessionId.make("session-native"),
    threadId,
    runtimePolicy,
    modelSelection,
  });
  const providerThread = yield* runtime.ensureThread({ threadId, runtimePolicy, modelSelection });
  const now = yield* DateTime.now;
  const events = yield* Queue.unbounded<A.ProviderAdapterV2Event>();
  yield* runtime.events.pipe(
    Stream.runForEach((e) => Queue.offer(events, e)),
    Effect.forkScoped,
  );
  const until = (type: A.ProviderAdapterV2Event["type"]) =>
    Effect.gen(function* () {
      const records: A.ProviderAdapterV2Event[] = [];
      while (true) {
        const e = yield* Queue.take(events);
        records.push(e);
        if (e.type === type) return records;
      }
    });
  const input = (
    bound: OrchestrationV2ProviderThread,
    ordinal = 1,
    background = false,
  ): A.ProviderAdapterV2TurnInput => ({
    appThread: {
      id: threadId,
      projectId: ProjectId.make("test-project"),
      title: "Native",
      createdBy: "user",
      creationSource: "web",
      providerInstanceId: instanceId,
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      activeProviderThreadId: bound.id,
      lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
      forkedFrom: null,
      createdAt: now,
      updatedAt: now,
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      lastVisitedAt: null,
      deletedAt: null,
    },
    threadId,
    runId: RunId.make("run-" + ordinal),
    runOrdinal: ordinal,
    providerTurnOrdinal: ordinal,
    attemptId: RunAttemptId.make("attempt-" + ordinal),
    rootNodeId: NodeId.make("root-" + ordinal),
    providerThread: bound,
    message: {
      messageId: MessageId.make("message-" + ordinal),
      text: background ? "" : "hello",
      attachments: [],
      createdBy: background ? "agent" : "user",
      creationSource: background ? "provider" : "web",
    },
    modelSelection,
    runtimePolicy,
  });
  return { input, until, providerThread, runtime };
});

describe("native conversation runtime", () => {
  it.effect(
    "keeps one message through deltas and history, and retains the native identity of a restored thread",
    () =>
      Effect.gen(function* () {
        const runs: string[] = [];
        const { input, until, providerThread, runtime } = yield* harness({
          canonicalSessionId: async (id) => (id === "fx-new-old" ? "resident@node" : id),
          history: async (id) => [{ id, role: "assistant", text: "prior" }],
          run: async ({ sessionId, emit }) => {
            runs.push(sessionId ?? "new");
            emit({ kind: "bound", id: "resident@node" });
            emit({ kind: "started", id: "remote-turn" });
            emit({ kind: "assistant", id: "msg", text: "he", partial: true });
            emit({ kind: "assistant", id: "msg", text: "hello" });
            emit({ kind: "end", status: "completed" });
          },
        });
        const oldDriver = ProviderDriverKind.make("acpRegistry");
        const restored = yield* runtime.resumeThread!({
          providerThread: {
            ...providerThread,
            driver: oldDriver,
            nativeThreadRef: { strength: "strong", driver: oldDriver, nativeId: "fx-new-old" },
          },
        });
        expect(restored.id).toBe(providerThread.id);
        expect(restored.driver).toBe(driver);
        expect(restored.nativeThreadRef?.nativeId).toBe("resident@node");
        expect(
          (yield* runtime.readThreadSnapshot!({ providerThread: restored })).messages[0]?.text,
        ).toBe("prior");
        yield* runtime.startTurn(input(restored));
        const events = yield* until("turn.terminal");
        expect(runs).toEqual(["resident@node"]);
        const replies = events.filter((x) => x.type === "message.updated").map((e) => e.message);
        expect(replies.map((m) => m.text)).toEqual(["he", "hello"]);
        expect(replies[1]?.id).toBe(replies[0]?.id);
        expect(
          events.filter((x) => x.type === "provider_thread.updated").at(-1)?.providerThread
            .nativeThreadRef?.nativeId,
        ).toBe("resident@node");
        expect(events.at(-1)).toMatchObject({ status: "completed" });
      }).pipe(Effect.provide(layer)),
  );

  it.effect(
    "steers and stops the matching turn while an approval is pending, without granting it",
    () =>
      Effect.gen(function* () {
        const marker = Promise.withResolvers<void>();
        const sent: string[] = [];
        const { input, until, providerThread, runtime } = yield* harness({
          run: async ({ emit }) => {
            emit({
              kind: "approval",
              id: "confirm",
              title: "Write",
              description: "Change file",
              options: [{ id: "allow", label: "Allow", action: "accept" }],
            });
            await marker.promise;
            emit({ kind: "end", status: "interrupted" });
          },
          answer: async () => {
            sent.push("answered");
          },
          steer: async (message) => {
            sent.push(message.text);
          },
          interrupt: async () => {
            marker.resolve();
          },
        });
        const request = input(providerThread);
        yield* runtime.startTurn(request);
        const events = yield* until("runtime_request.updated");
        const providerTurnId = events.find((e) => e.type === "provider_turn.updated")!.providerTurn
          .id;
        const target = { providerThread, providerTurnId };
        yield* runtime.steerTurn!({
          ...target,
          threadId,
          runId: request.runId,
          message: { ...request.message, text: "follow-up" },
        });
        yield* runtime.interruptTurn(target);
        const final = yield* until("turn.terminal");
        expect(sent).toEqual(["follow-up"]);
        expect(final.at(-1)).toMatchObject({ status: "interrupted" });
        expect(
          final.find((e) => e.type === "runtime_request.updated")?.runtimeRequest.status,
        ).not.toBe("pending");
      }).pipe(Effect.provide(layer)),
  );

  it.effect("delivers a later native result exactly once without sending another prompt", () =>
    Effect.gen(function* () {
      let sends = 0;
      const background = Promise.withResolvers<readonly DirectEvent[]>();
      const { input, until, providerThread, runtime } = yield* harness({
        run: async ({ emit }) => {
          sends++;
          emit({ kind: "bound", id: "remote" });
          emit({ kind: "end", status: "completed" });
        },
        next: async () => (sends === 1 ? background.promise : []),
      });
      yield* runtime.startTurn(input(providerThread));
      const completed = yield* until("turn.terminal");
      const bound = completed
        .filter((e) => e.type === "provider_thread.updated")
        .at(-1)!.providerThread;
      background.resolve([
        { kind: "assistant", id: "answer", text: "later" },
        { kind: "end", status: "completed" },
      ]);
      const continuation = yield* (yield* Continuations.ProviderContinuationRequests).take;
      expect(continuation.providerThreadId).toBe(bound.id);
      yield* runtime.startTurn(input(bound, 2, true));
      const later = yield* until("turn.terminal");
      expect(later.filter((e) => e.type === "message.updated").map((e) => e.message.text)).toEqual([
        "later",
      ]);
      expect(sends).toBe(1);
    }).pipe(Effect.provide(layer)),
  );

  it.effect("still sends a user follow-up that overtakes a pending result", () =>
    Effect.gen(function* () {
      const sent: string[] = [];
      const { input, until, providerThread, runtime } = yield* harness({
        run: async ({ message, emit }) => {
          sent.push(message.text);
          emit({ kind: "bound", id: "remote" });
          emit({ kind: "end", status: "completed" });
        },
        next: async () =>
          sent.length === 1
            ? [
                { kind: "assistant", id: "background", text: "later" },
                { kind: "end", status: "completed" },
              ]
            : [],
      });
      yield* runtime.startTurn(input(providerThread));
      const completed = yield* until("turn.terminal");
      const bound = completed
        .filter((e) => e.type === "provider_thread.updated")
        .at(-1)!.providerThread;
      yield* (yield* Continuations.ProviderContinuationRequests).take;
      yield* runtime.startTurn(input(bound, 2));
      const result = yield* until("turn.terminal");
      expect(sent).toEqual(["hello", "hello"]);
      expect(result.filter((e) => e.type === "message.updated").map((e) => e.message.text)).toEqual(
        ["later"],
      );
    }).pipe(Effect.provide(layer)),
  );

  it.effect("forwards runtimeMode and preserves native session ids upgraded from acpRegistry", () =>
    Effect.gen(function* () {
      let captured: {
        sessionId?: string | undefined;
        runtimeMode?: string | undefined;
      } = {};
      const { input, until, providerThread, runtime } = yield* harness({
        canonicalSessionId: async (id) => `canonical:${id}`,
        run: async ({ sessionId, runtimeMode, emit }) => {
          captured = { sessionId, runtimeMode };
          if (sessionId) emit({ kind: "bound", id: sessionId });
          emit({ kind: "assistant", id: "out", text: '{"ok":true}' });
          emit({ kind: "end", status: "completed" });
        },
      });
      const upgradedThread = yield* runtime.ensureThread({
        threadId,
        title: "Upgraded room member",
        modelSelection,
        runtimePolicy,
        providerSessionId: ProviderSessionId.make("session-native"),
        existingProviderThread: {
          ...providerThread,
          driver: ProviderDriverKind.make("acpRegistry"),
          status: "idle",
          nativeThreadRef: {
            driver: ProviderDriverKind.make("acpRegistry"),
            nativeId: "legacy-session-42",
            strength: "strong",
          },
        },
      });
      expect(upgradedThread.nativeThreadRef?.nativeId).toBe("canonical:legacy-session-42");
      const base = input(upgradedThread, 1);
      yield* runtime.startTurn({
        ...base,
        runtimePolicy,
      });
      yield* until("turn.terminal");
      expect(captured).toEqual({
        sessionId: "canonical:legacy-session-42",
        runtimeMode: "full-access",
      });
    }).pipe(Effect.provide(layer)),
  );
});
