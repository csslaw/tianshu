import type {
  ModelSelection,
  OrchestrationV2ProviderThread,
  OrchestrationV2ConversationMessage,
  ProviderDriverKind,
  ProviderInstanceId,
} from "@t3tools/contracts";
import * as A from "@t3tools/provider-core/server/ProviderAdapter";
import { ProviderHost } from "@t3tools/provider-core/server/ProviderHost";
import { IdAllocatorV2 } from "@t3tools/provider-core/server/IdAllocator";
import { ProviderContinuationRequests } from "@t3tools/provider-core/server/ProviderContinuationRequests";
import { turnScopedSelectionTransition } from "@t3tools/provider-core/server/selectionTransition";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import type * as Cause from "effect/Cause";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as FileSystem from "effect/FileSystem";
import * as Fiber from "effect/Fiber";
import { McpProviderSessions } from "@t3tools/provider-core/server/McpProviderSessions";
import type { DirectClient, DirectMessage, DirectEvent } from "./client.ts";
import { isDirectError, DirectError } from "./value.ts";
import { directCapabilities } from "./capabilities.ts";
import { projectTurn } from "./turn.ts";

export const makeDirectAdapter = Effect.fn("DirectProvider.adapter")(function* (
  driver: ProviderDriverKind,
  instanceId: ProviderInstanceId,
  connect: () => DirectClient,
) {
  const tools = yield* McpProviderSessions;
  const allocator = yield* IdAllocatorV2;
  const host = yield* ProviderHost;
  const fs = yield* FileSystem.FileSystem;
  const continuations = yield* ProviderContinuationRequests;
  const ids = allocator.derive;
  const sample = connect();
  const capabilities = directCapabilities(!!sample.answer, !!sample.steer, true);
  const asMessage = Effect.fn("DirectProvider.message")(function* (
    message: A.ProviderAdapterV2TurnMessage,
    selection: ModelSelection,
  ) {
    const files = yield* Effect.forEach(
      message.attachments,
      Effect.fnUntraced(function* (a) {
        const path = host.resolveAttachmentPath(a);
        if (path === null) return yield* new DirectError({ reason: "attachment" });
        const bytes = yield* fs
          .readFile(path)
          .pipe(Effect.mapError((cause) => new DirectError({ reason: "attachment", cause })));
        if (bytes.byteLength !== a.sizeBytes)
          return yield* new DirectError({ reason: "attachment" });
        return { name: a.name, mime: a.mimeType, bytes, path };
      }),
    );
    return { id: message.messageId, text: message.text, selection, files } satisfies DirectMessage;
  });
  const openSession = Effect.fn("DirectProvider.openSession")(function* (
    input: A.ProviderAdapterV2OpenSessionInput,
  ) {
    const { threadId, providerSessionId } = input;
    const cwd = input.runtimePolicy.cwd;
    if (!cwd) return yield* new A.ProviderAdapterOpenSessionError({ driver, providerSessionId });
    const client = connect();
    const at = yield* DateTime.now;
    const queue = yield* Queue.unbounded<A.ProviderAdapterV2Event, Cause.Done>();
    const scope = yield* Effect.scope;
    let closed = false;
    let active: ReturnType<typeof projectTurn> | undefined;
    let listening: Fiber.Fiber<void> | undefined;
    let wake: readonly DirectEvent[] | undefined;
    let bound: OrchestrationV2ProviderThread | undefined;
    const publish = (event: A.ProviderAdapterV2Event) => {
      if (closed) return;
      if (event.type === "provider_thread.updated") bound = event.providerThread;
      Queue.offerUnsafe(queue, event);
    };
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        closed = true;
        client.dispose?.();
        Queue.endUnsafe(queue);
      }),
    );
    let unresolved: DirectError | undefined;
    const ensure = Effect.fn("DirectProvider.ensure")(function* ({
      existingProviderThread: existing,
      threadId: owner,
      forceNewNativeThread,
    }: A.ProviderAdapterV2EnsureThreadInput) {
      const reference = forceNewNativeThread
        ? undefined
        : (existing?.nativeThreadRef?.nativeId ??
          (existing ? undefined : input.initialNativeThreadId));
      unresolved = undefined;
      let nativeId = reference;
      const canonical = client.canonicalSessionId;
      // The run attempt records this id before startTurn. A later alias change looks like a rollback.
      if (canonical && reference) {
        const result = yield* Effect.result(
          Effect.tryPromise({
            try: (signal) => canonical(reference, signal),
            catch: (cause) =>
              isDirectError(cause) ? cause : new DirectError({ reason: "missing", cause }),
          }),
        );
        if (result._tag === "Success") nativeId = result.success;
        else unresolved = result.failure;
      }
      const now = DateTime.nowUnsafe();
      const linked = {
        driver,
        providerInstanceId: instanceId,
        providerSessionId,
        appThreadId: owner,
        status: "idle" as const,
        updatedAt: now,
        nativeThreadRef: nativeId ? { driver, nativeId, strength: "strong" as const } : null,
      };
      bound = existing
        ? { ...existing, ...linked }
        : {
            ...linked,
            id: ids.providerThread({
              driver,
              providerInstanceId: instanceId,
              nativeThreadId: nativeId ?? String(providerSessionId),
            }),
            ownerNodeId: null,
            nativeConversationHeadRef: null,
            firstRunOrdinal: null,
            lastRunOrdinal: null,
            handoffIds: [],
            forkedFrom: null,
            pendingBackgroundTasks: [],
            contextUsage: null,
            nativeMetadata: null,
            goal: null,
            createdAt: now,
          };
      return bound;
    });
    const watch = Effect.fn("DirectProvider.next")(function* (
      thread: OrchestrationV2ProviderThread,
    ) {
      const next = client.next;
      if (!next || !thread.nativeThreadRef || closed) return;
      const events = yield* Effect.tryPromise({
        try: next,
        catch: () => new DirectError({ reason: "offline" }),
      }).pipe(Effect.orElseSucceed(() => []));
      if (events.length === 0 || active || closed || bound?.id !== thread.id) return;
      wake = events;
      const clear = () =>
        Effect.sync(() => {
          if (wake === events) wake = undefined;
        });
      yield* continuations.offer({
        threadId,
        providerThreadId: thread.id,
        driver,
        delivery: "adapter_buffered",
        detail: null,
        dispatchIfCurrent: (effect) =>
          Effect.suspend(() =>
            wake === events && !closed ? effect.pipe(Effect.asSome) : Effect.succeedNone,
          ),
        clearIfCurrent: clear,
        onRunEndedWithoutStarting: clear,
      });
    });
    const startTurn = Effect.fn("DirectProvider.startTurn")(function* (
      request: A.ProviderAdapterV2TurnInput,
    ) {
      // A failed resume would trigger creation of a new session. Keep the original binding until it resolves.
      if (unresolved)
        return yield* new A.ProviderAdapterProtocolError({ driver, detail: unresolved.message });
      if (active && !active.ended)
        return yield* new A.ProviderAdapterProtocolError({
          driver,
          reason: "previous_turn_active",
          detail: "A turn is still active.",
        });
      if (listening) yield* Fiber.interrupt(listening);
      const pending = wake;
      wake = undefined;
      const thread = request.providerThread;
      const id = thread.nativeThreadRef?.nativeId;
      if (!id && request.nativeThreadHasTurns && !pending)
        return yield* new A.ProviderAdapterProtocolError({
          driver,
          detail: "The previous native thread is not bound.",
        });
      const message = yield* asMessage(request.message, request.modelSelection).pipe(
        Effect.mapError(
          (cause) =>
            new A.ProviderAdapterProtocolError({
              driver,
              detail: "Attachment unavailable.",
              reason: "attachment_unreadable",
              cause,
            }),
        ),
      );
      const localTools = driver === "zcode" ? yield* tools.read(threadId) : undefined;
      const turn = projectTurn(driver, providerSessionId, ids, request, publish);
      active = turn;
      const run = Effect.tryPromise({
        try: async (signal) => {
          if (pending) {
            const background =
              request.message.creationSource === "provider" &&
              !message.text.trim() &&
              !message.files.length;
            for (const event of pending)
              if (background || (event.kind !== "end" && event.kind !== "started"))
                turn.emit(event);
            if (background) return;
          }
          await client.run({
            cwd,
            message,
            signal,
            emit: turn.emit,
            ...(localTools?.providerInstanceId === instanceId
              ? {
                  tools: {
                    url: localTools.endpoint,
                    authorization: localTools.authorizationHeader,
                  },
                }
              : {}),
            ...(id ? { sessionId: id } : {}),
            ...(request.resume ? { resume: true } : {}),
            ...(request.runtimePolicy.runtimeMode
              ? { runtimeMode: request.runtimePolicy.runtimeMode }
              : {}),
          });
        },
        catch: (cause) =>
          isDirectError(cause) ? cause : new DirectError({ reason: "turn", cause }),
      });
      yield* run.pipe(
        Effect.match({
          onSuccess: () => {
            if (!turn.ended) turn.emit({ kind: "end", status: "failed" });
          },
          onFailure: (error) =>
            turn.emit({
              kind: "end",
              status: error.reason === "interrupted" ? "interrupted" : "failed",
              reason: error.message,
            }),
        }),
        Effect.flatMap(
          Effect.fnUntraced(function* () {
            if (active !== turn) return;
            active = undefined;
            if (client.next && turn.thread.nativeThreadRef && !closed)
              listening = yield* watch(turn.thread).pipe(Effect.forkIn(scope));
          }),
        ),
        Effect.forkIn(scope),
        Effect.asVoid,
      );
    });

    const runtime: A.ProviderAdapterV2SessionRuntime = {
      driver,
      instanceId,
      providerSessionId,
      providerSession: {
        id: providerSessionId,
        driver,
        providerInstanceId: instanceId,
        status: "ready",
        cwd,
        model: input.modelSelection.model,
        capabilities,
        createdAt: at,
        updatedAt: at,
        lastError: null,
        extensionStatuses: [],
      },
      events: Stream.fromQueue(queue),
      canResumeAfterRestart: true,
      hasPendingBackgroundWork: Effect.sync(() => !!wake),
      ensureThread: ensure,
      resumeThread: (q) =>
        ensure({
          existingProviderThread: q.providerThread,
          threadId: q.threadId ?? threadId,
          modelSelection: q.modelSelection ?? input.modelSelection,
          runtimePolicy: q.runtimePolicy ?? input.runtimePolicy,
        }),
      startTurn,
      readThreadSnapshot: Effect.fn("DirectProvider.snapshot")(function* ({ providerThread }) {
        const nativeId = providerThread.nativeThreadRef?.nativeId;
        const lines = nativeId
          ? yield* Effect.tryPromise({
              try: (signal) => client.history(nativeId, cwd, signal),
              catch: (cause) =>
                new A.ProviderAdapterReadThreadSnapshotError({
                  driver,
                  providerThreadId: providerThread.id,
                  cause,
                }),
            })
          : [];
        const messages = lines.map((line): OrchestrationV2ConversationMessage => {
          const time =
            line.at && Number.isFinite(Date.parse(line.at))
              ? DateTime.makeUnsafe(line.at)
              : providerThread.createdAt;
          return {
            id: ids.messageFromProviderItem({
              driver,
              nativeItemId: providerThread.id + ":" + line.id,
            }),
            threadId,
            runId: null,
            nodeId: null,
            role: line.role === "user" ? "user" : "assistant",
            text: line.text,
            createdBy: line.role === "user" ? "user" : "agent",
            creationSource: "provider",
            streaming: false,
            attachments: [],
            createdAt: time,
            updatedAt: time,
          };
        });
        return {
          providerThread,
          messages,
          reasoningMessageIds: messages
            .filter((_, i) => lines[i]?.role === "reasoning")
            .map((x) => x.id),
          providerTurns: [],
          runtimeRequests: [],
        };
      }),
      steerTurn: Effect.fn("DirectProvider.steer")(function* (q) {
        const addr = {
          driver,
          providerThreadId: q.providerThread.id,
          providerTurnId: q.providerTurnId,
        };
        const steer = client.steer;
        if (!steer) return yield* new A.ProviderAdapterSteerRunUnsupportedError(addr);
        if (!active || active.providerTurnId !== q.providerTurnId)
          return yield* new A.ProviderAdapterSteerDeclinedError(addr);
        const message = yield* asMessage(q.message, q.modelSelection ?? input.modelSelection).pipe(
          Effect.mapError((cause) => new A.ProviderAdapterSteerRunError({ ...addr, cause })),
        );
        yield* Effect.tryPromise({
          try: (signal) => steer(message, signal),
          catch: (cause) => new A.ProviderAdapterSteerRunError({ ...addr, cause }),
        });
      }),
      interruptTurn: (q) =>
        Effect.suspend(() => {
          if (!active || active.ended || q.providerTurnId !== active.providerTurnId)
            return Effect.void;
          return Effect.tryPromise({
            try: client.interrupt,
            catch: (cause) =>
              new A.ProviderAdapterInterruptError({
                driver,
                providerTurnId: q.providerTurnId,
                providerThreadId: q.providerThread.id,
                cause,
              }),
          });
        }),
      respondToRuntimeRequest: Effect.fn("DirectProvider.respond")(function* (answer) {
        const turn = active;
        const pending = turn?.pending.get(answer.requestId);
        const respond = client.answer;
        if (!turn || !pending || !respond)
          return yield* new A.ProviderAdapterRuntimeRequestResponseError({
            driver,
            requestId: answer.requestId,
          });
        yield* Effect.tryPromise({
          try: (signal) => respond(pending.external, answer.decision, answer.answers, signal),
          catch: (cause) =>
            new A.ProviderAdapterRuntimeRequestResponseError({
              driver,
              requestId: answer.requestId,
              cause,
            }),
        });
        turn.resolve(answer.requestId, answer);
      }),
      rollbackThread: (q) =>
        Effect.fail(
          new A.ProviderAdapterRollbackThreadError({
            driver,
            providerThreadId: q.providerThread.id,
          }),
        ),
      forkThread: (q) =>
        Effect.fail(
          new A.ProviderAdapterForkThreadError({
            driver,
            providerThreadId: q.sourceProviderThread.id,
          }),
        ),
    };
    return runtime;
  });
  return A.ProviderAdapterV2.of({
    driver,
    instanceId,
    openSession,
    getCapabilities: Effect.fn("DirectProvider.getCapabilities")(() =>
      Effect.succeed(capabilities),
    ),
    planSelectionTransition: Effect.fn("DirectProvider.planSelectionTransition")(() =>
      Effect.succeed(turnScopedSelectionTransition()),
    ),
  });
});
