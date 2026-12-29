import {
  RuntimeRequestId,
  type OrchestrationV2ExecutionNode,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2ProviderTurn,
  type OrchestrationV2RuntimeRequest,
  type OrchestrationV2TurnItem,
  type ProviderDriverKind,
  type ProviderSessionId,
} from "@t3tools/contracts";
import type { IdAllocatorV2Derive } from "@t3tools/provider-core/server/IdAllocator";
import type {
  ProviderAdapterV2TurnInput,
  ProviderAdapterV2RuntimeRequestResponseInput,
  ProviderAdapterV2Event,
} from "@t3tools/provider-core/server/ProviderAdapter";
import { makeProviderFailure } from "@t3tools/provider-core/server/failure";
import * as DateTime from "effect/DateTime";
import type { DirectEvent } from "./client.ts";

interface Pending {
  request: OrchestrationV2RuntimeRequest;
  node: OrchestrationV2ExecutionNode;
  item: OrchestrationV2TurnItem;
  external: string;
}

export function projectTurn(
  driver: ProviderDriverKind,
  session: ProviderSessionId,
  ids: IdAllocatorV2Derive,
  input: ProviderAdapterV2TurnInput,
  publish: (event: ProviderAdapterV2Event) => void,
) {
  const { threadId, runId, rootNodeId, runOrdinal } = input;
  const providerThreadId = input.providerThread.id;
  const nativeTurnId = String(input.attemptId);
  const providerTurnId = ids.providerTurn({ driver, nativeTurnId });
  const startedAt = DateTime.nowUnsafe();
  const ref = (nativeId: string, strength: "strong" | "weak" = "strong") => ({
    nativeId,
    driver,
    strength,
  });
  let thread: OrchestrationV2ProviderThread = {
    ...input.providerThread,
    status: "active",
    driver,
    providerSessionId: session,
    firstRunOrdinal: input.providerThread.firstRunOrdinal ?? runOrdinal,
    lastRunOrdinal: runOrdinal,
    updatedAt: startedAt,
  };
  let turn: OrchestrationV2ProviderTurn = {
    id: providerTurnId,
    providerThreadId,
    nodeId: rootNodeId,
    runAttemptId: input.attemptId,
    nativeTurnRef: ref(nativeTurnId, "weak"),
    ordinal: input.providerTurnOrdinal,
    status: "running",
    startedAt,
    completedAt: null,
  };
  let lastOrdinal = input.providerTurnOrdinal * 100;
  let ended = false;
  const open = new Map<
    string,
    Extract<DirectEvent, { kind: "assistant" | "reasoning" | "tool" }>
  >();
  const pending = new Map<RuntimeRequestId, Pending>();
  const seen = new Map<string, { ordinal: number; at: DateTime.Utc }>();
  const updateThread = (patch: Partial<OrchestrationV2ProviderThread>) => {
    thread = { ...thread, ...patch, updatedAt: DateTime.nowUnsafe() };
    publish({ type: "provider_thread.updated", driver, providerThread: thread });
  };
  const updateTurn = (patch: Partial<OrchestrationV2ProviderTurn>) => {
    turn = {
      ...turn,
      ...patch,
      ...(thread.nativeThreadRef ? { nativeThreadRef: thread.nativeThreadRef } : {}),
    };
    publish({ type: "provider_turn.updated", driver, providerTurn: turn });
  };
  const item = (key: string) => {
    const now = DateTime.nowUnsafe();
    const meta = seen.get(key) ?? { ordinal: ++lastOrdinal, at: now };
    seen.set(key, meta);
    const identity = { driver, nativeItemId: nativeTurnId + ":" + key };
    const nodeId = ids.nodeFromProviderItem(identity);
    const common = {
      threadId,
      runId,
      providerThreadId,
      providerTurnId,
      nativeItemRef: ref(identity.nativeItemId, "weak"),
      startedAt: meta.at,
    };
    return {
      identity,
      base: {
        ...common,
        id: ids.turnItemFromProviderItem(identity),
        nodeId,
        parentItemId: null,
        ordinal: meta.ordinal,
        updatedAt: now,
      },
      node: {
        ...common,
        id: nodeId,
        parentNodeId: rootNodeId,
        rootNodeId,
        countsForRun: false,
        runtimeRequestId: null,
        checkpointScopeId: null,
      },
    };
  };
  const resolve = (id: RuntimeRequestId, answer?: ProviderAdapterV2RuntimeRequestResponseInput) => {
    const entry = pending.get(id);
    if (!entry) return;
    pending.delete(id);
    const now = DateTime.nowUnsafe();
    const status = answer ? "completed" : "cancelled";
    publish({
      type: "runtime_request.updated",
      driver,
      threadId,
      runtimeRequest: {
        ...entry.request,
        status: answer ? "resolved" : "cancelled",
        resolvedAt: now,
        ...(answer?.decision ? { decision: answer.decision } : {}),
        ...(answer?.answers ? { answers: answer.answers } : {}),
      },
    });
    publish({ type: "node.updated", driver, node: { ...entry.node, status, completedAt: now } });
    publish({
      type: "turn_item.updated",
      driver,
      turnItem: { ...entry.item, status, updatedAt: now, completedAt: now },
    });
  };
  const ask = (event: Extract<DirectEvent, { kind: "approval" | "question" }>) => {
    const { base, node } = item("ask:" + event.id);
    const requestId = RuntimeRequestId.make(providerTurnId + ":" + event.id);
    const kind = event.kind === "approval" ? "approval_request" : "user_input_request";
    const live: OrchestrationV2RuntimeRequest = {
      id: requestId,
      nodeId: base.nodeId,
      providerTurnId,
      nativeRequestRef: ref(event.id),
      kind: event.kind === "approval" ? "command" : "user_input",
      status: "pending",
      responseCapability: { type: "live", providerSessionId: session },
      createdAt: base.startedAt,
      resolvedAt: null,
    };
    const waiting: OrchestrationV2ExecutionNode = {
      ...node,
      runtimeRequestId: requestId,
      kind,
      status: "waiting",
      completedAt: null,
    };
    const common = { ...base, requestId, status: "waiting" as const, completedAt: null };
    const prompt: OrchestrationV2TurnItem =
      event.kind === "approval"
        ? {
            ...common,
            title: event.title,
            type: "approval_request",
            requestKind: "command",
            prompt: event.description,
            options: event.options.map((o) => ({ decision: o.action, label: o.label })),
          }
        : {
            ...common,
            title: null,
            type: "user_input_request",
            questions: event.questions.map((q) => ({ ...q, header: q.question })),
          };
    pending.set(requestId, { request: live, node: waiting, item: prompt, external: event.id });
    publish({ type: "node.updated", driver, node: waiting });
    publish({ type: "runtime_request.updated", driver, threadId, runtimeRequest: live });
    publish({ type: "turn_item.updated", driver, turnItem: prompt });
  };
  const write = (
    event: Extract<DirectEvent, { kind: "assistant" | "reasoning" | "tool" }>,
    closing = false,
  ) => {
    const key = event.kind + ":" + event.id;
    const { base, node, identity } = item(key);
    const isTool = event.kind === "tool";
    const status = isTool ? event.status : event.partial ? "running" : "completed";
    const streaming = !closing && status === "running";
    const shared = {
      ...base,
      status: closing ? ("interrupted" as const) : status,
      completedAt: streaming ? null : base.updatedAt,
    };
    if (streaming) open.set(key, event);
    else open.delete(key);
    publish({
      type: "node.updated",
      driver,
      node: {
        ...node,
        status: shared.status,
        completedAt: shared.completedAt,
        kind: isTool ? "tool_call" : event.kind === "assistant" ? "assistant_message" : "reasoning",
      },
    });
    if (isTool) {
      publish({
        type: "turn_item.updated",
        driver,
        turnItem: {
          ...shared,
          title: event.name,
          toolName: event.name,
          type: "dynamic_tool",
          input: event.input ?? {},
          output: event.output,
        },
      });
    } else if (event.kind === "assistant") {
      const messageId = ids.messageFromProviderItem(identity);
      publish({
        type: "turn_item.updated",
        driver,
        turnItem: {
          ...shared,
          title: null,
          type: "assistant_message",
          messageId,
          text: event.text,
          streaming,
        },
      });
      publish({
        type: "message.updated",
        driver,
        message: {
          id: messageId,
          threadId,
          runId,
          nodeId: base.nodeId,
          role: "assistant",
          text: event.text,
          attachments: [],
          streaming,
          createdBy: "agent",
          creationSource: "provider",
          createdAt: base.startedAt,
          updatedAt: base.updatedAt,
        },
      });
    } else
      publish({
        type: "turn_item.updated",
        driver,
        turnItem: { ...shared, title: null, type: "reasoning", text: event.text, streaming },
      });
  };

  const emit = (event: DirectEvent) => {
    if (ended) return;
    switch (event.kind) {
      case "started":
        return updateTurn({ nativeTurnRef: ref(event.id) });
      case "bound":
        return updateThread({ nativeThreadRef: ref(event.id) });
      case "context":
        return updateThread({
          contextUsage: {
            usedTokens: event.used,
            ...(event.window ? { maxTokens: event.window } : {}),
          },
        });
      case "notice":
        return write({ kind: "assistant", id: "note:" + lastOrdinal, text: event.text });
      case "tool":
      case "assistant":
      case "reasoning":
        return write(event);
      case "approval":
      case "question":
        return ask(event);
      case "settled": {
        for (const [id, entry] of pending) if (entry.external === event.id) resolve(id);
        return;
      }
      case "end": {
        ended = true;
        for (const id of pending.keys()) resolve(id);
        for (const value of open.values()) write(value, true);
        updateTurn({ status: event.status, completedAt: DateTime.nowUnsafe() });
        updateThread({ status: "idle" });
        const base = {
          type: "turn.terminal" as const,
          driver,
          providerThreadId,
          providerTurnId,
          runOrdinal,
          threadDisposition: "reusable" as const,
        };
        if (event.status === "failed") {
          const failure = makeProviderFailure({
            message: event.reason ?? "The native turn did not complete.",
            class: "provider_error",
            retryable: false,
          });
          publish({ ...base, status: "failed", failureItemOrdinal: ++lastOrdinal, failure });
        } else publish({ ...base, status: event.status, failure: null });
        return;
      }
    }
  };
  updateThread({});
  updateTurn({});
  return {
    emit,
    resolve,
    pending,
    providerTurnId,
    get thread() {
      return thread;
    },
    get ended() {
      return ended;
    },
  };
}
