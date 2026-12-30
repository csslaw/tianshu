import * as DateTime from "effect/DateTime";
import type { ProviderApprovalDecision, ProviderUserInputAnswers } from "@t3tools/contracts";
import { DirectError, fields, rows, string, type Fields } from "../value.ts";
import type { DirectEvent, HistoricalLine } from "../client.ts";
import type { Request } from "./stdio.ts";

export type Send = (event: DirectEvent) => void;
export function zcodeHistory(reply: Fields): HistoricalLine[] {
  return rows(reply.messages).flatMap((m) => {
    const info = fields(m.info);
    const id = string(info.id) ?? string(info.messageId);
    const time = fields(info.time).created ?? info.createdAt;
    if (
      !id ||
      fields(info.semantics).transcriptVisibility === "hidden" ||
      !["assistant", "user"].includes(String(info.role))
    )
      return [];
    return rows(m.parts).flatMap((part, index): HistoricalLine[] => {
      if (part.type !== "text" && part.type !== "reasoning") return [];
      const text = string(part.text) ?? string(part.content);
      if (!text) return [];
      const at =
        typeof time === "number" && Number.isFinite(time) && Math.abs(time) < 8e15
          ? DateTime.formatIso(DateTime.makeUnsafe(time))
          : string(time);
      return [
        {
          id: id + ":" + index,
          role:
            part.type === "reasoning" ? "reasoning" : info.role === "user" ? "user" : "assistant",
          text,
          ...(at ? { at } : {}),
        },
      ];
    });
  });
}

function questions(params: Fields) {
  const schema = fields(params.schema);
  return rows(params.questions ?? schema.questions ?? fields(params.input).questions).flatMap(
    (q, i) => {
      const question = string(q.question);
      if (!question) return [];
      const options = rows(q.options).flatMap((o) => {
        const label = string(o.label) ?? string(o.value);
        return label ? [{ label, description: string(o.description) ?? label }] : [];
      });
      return [{ id: "answer_" + i, question, options }];
    },
  );
}

export function interaction(req: Request, emit: Send) {
  const { params, method } = req;
  const id = String(req.id);
  if (
    method === "interaction/requestUserInput" &&
    fields(params.schema).interaction !== "plan_approval"
  ) {
    const prompts = questions(params);
    if (!prompts.length) return false;
    emit({ kind: "question", id, questions: prompts });
    return true;
  }
  if (method !== "interaction/requestPermission" && method !== "interaction/requestUserInput")
    return false;
  const title = string(params.toolName) ?? string(params.title) ?? "Plan";
  const body =
    string(params.description) ??
    string(params.message) ??
    JSON.stringify(params.input ?? params.toolInput ?? {}).slice(0, 10000);
  emit({
    kind: "approval",
    id,
    title,
    description: body,
    options: [
      { id: "allow", action: "accept", label: "Allow once" },
      { id: "deny", action: "decline", label: "Decline" },
    ],
  });
  return true;
}

export function response(
  req: Request,
  decision?: ProviderApprovalDecision,
  answers?: ProviderUserInputAnswers,
) {
  const approve =
    decision === "accept" || decision === "acceptForSession" || decision === "acceptAlways";
  if (req.method === "interaction/requestPermission")
    return { decision: approve ? "allow" : "deny" };
  if (fields(req.params.schema).interaction === "plan_approval")
    return approve ? { action: "accept", content: { answer_0: "approve" } } : { action: "decline" };
  if (!answers || decision === "decline" || decision === "cancel") return { action: "decline" };
  const values: Record<string, string> = {};
  for (const q of questions(req.params)) {
    const value = answers[q.id];
    if (typeof value === "string") values[q.question] = value;
    else if (Array.isArray(value) && value.every((v) => typeof v === "string"))
      values[q.question] = value.join(", ");
    else throw new DirectError({ reason: "request" });
  }
  return { action: "accept", content: { answers: values } };
}

export type ResolvedInteraction = {
  requestId?: string | undefined;
  toolCallId?: string | undefined;
};

export class ZcodeTurn {
  readonly done = Promise.withResolvers<void>();
  private readonly emit: Send;
  private readonly onResolved: ((info: ResolvedInteraction) => void) | undefined;
  private active: string | undefined;
  private block: { kind: "assistant" | "reasoning"; id: string; text: string } | undefined;
  private seq = 0;
  private readonly tools = new Map<string, { name: string; input: unknown }>();
  stopping = false;
  ended = false;
  constructor(emit: Send, onResolved?: (info: ResolvedInteraction) => void) {
    this.emit = emit;
    this.onResolved = onResolved;
  }
  private flush() {
    if (this.block) this.emit(this.block);
    this.block = undefined;
  }
  finish(status: "completed" | "interrupted" | "failed", reason?: string) {
    if (this.ended) return;
    this.ended = true;
    this.flush();
    this.emit({ kind: "end", status, ...(reason ? { reason } : {}) });
    this.done.resolve();
  }
  receive(e: Fields) {
    if (this.ended) return;
    const p = fields(e.payload);
    const id = string(e.turnId) ?? string(p.turnId);
    if (this.active && id && this.active !== id) return;
    if (e.type === "turn.started") {
      this.active = id;
      if (id) this.emit({ kind: "started", id });
    } else if (e.type === "model.streaming") {
      const kind =
        p.kind === "text_delta" ? "assistant" : p.kind === "reasoning_delta" ? "reasoning" : null;
      if (!kind || typeof p.delta !== "string") return;
      if (this.block?.kind !== kind) {
        this.flush();
        this.block = { kind, id: "text-" + ++this.seq, text: "" };
      }
      this.block.text += p.delta;
      this.emit({ ...this.block, partial: true });
    } else if (e.type === "tool.updated") {
      const item = string(p.toolCallId);
      if (!item) return;
      this.flush();
      const previous = this.tools.get(item);
      const name = string(p.toolName) ?? previous?.name ?? "Tool";
      const input = p.input ?? previous?.input ?? {};
      this.tools.set(item, { name, input });
      const result = p.result ?? p.error ?? p.output;
      const output = typeof result === "string" ? result : JSON.stringify(result);
      this.emit({
        kind: "tool",
        name,
        id: item,
        input,
        ...(output ? { output: output.slice(0, 20000) } : {}),
        status: p.kind === "error" ? "failed" : p.kind === "result" ? "completed" : "running",
      });
    } else if (e.type === "permission.resolved" || e.type === "userInput.resolved") {
      const requestId = string(p.requestId);
      const toolCallId = string(p.toolCallId);
      if (requestId || toolCallId) {
        this.onResolved?.({
          ...(requestId ? { requestId } : {}),
          ...(toolCallId ? { toolCallId } : {}),
        });
      }
    } else if (e.type === "turn.failed" || e.type === "turn.completed") {
      const status =
        this.stopping ||
        ["cancelled", "canceled", "interrupted", "aborted"].includes(String(p.resultType))
          ? "interrupted"
          : e.type === "turn.failed" || String(p.resultType).startsWith("error")
            ? "failed"
            : "completed";
      const err = fields(p.error);
      const reason =
        status === "failed"
          ? (string(err.underlyingErrorMessage) ??
            string(err.message) ??
            string(p.message) ??
            string(p.reason))
          : undefined;
      this.finish(status, reason);
    } else if (e.type === "session.updated" || e.type === "state.updated") {
      const projection = fields(p.projection ?? fields(p.patch).projection ?? p);
      const used = projection.contextUsed;
      if (typeof used === "number")
        this.emit({
          kind: "context",
          used,
          ...(typeof projection.contextWindow === "number"
            ? { window: projection.contextWindow }
            : {}),
        });
    }
  }
}
