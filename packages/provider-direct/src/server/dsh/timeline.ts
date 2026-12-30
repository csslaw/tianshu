// @effect-diagnostics nodeBuiltinImport:off -- DSH persists this identifier across socket replays.
import * as NodeCrypto from "node:crypto";
import type { DirectEvent, HistoricalLine, NativeTurn } from "../client.ts";
import { fields, rows, string, type Fields, DirectError } from "../value.ts";
import type { Connection } from "./link.ts";

const PAGE = 400;
const seq = (event: Fields) => (typeof event.seq === "number" ? event.seq : -1);
const recorded = (data: Fields) =>
  rows(data.records)
    .filter((r) => r.type === "event")
    .map((r) => fields(r.event));
const text = (content: unknown) =>
  rows(content)
    .filter((c) => c.type === "text")
    .map((c) => string(c.text))
    .filter(Boolean)
    .join("\n");
export const address = (sessionId: string) => ({ kind: "session", sessionId });

export async function records(
  link: Connection,
  sessionId: string,
  opening: Fields,
  signal: AbortSignal,
  after = -1,
) {
  let data = opening;
  const all = recorded(data);
  while (data.hasMore && all[0] && seq(all[0]) > after + 1) {
    const beforeSeq = seq(all[0]);
    data = await link.call(
      "session/page",
      { request: { address: address(sessionId), beforeSeq, maxMessages: PAGE } },
      signal,
    );
    const older = recorded(data).filter((e) => seq(e) < beforeSeq);
    if (!older.length) break;
    all.unshift(...older);
    if (all.length > 100000) throw new DirectError({ reason: "too-large" });
  }
  return all;
}

export async function history(link: Connection, sessionId: string, signal: AbortSignal) {
  const feed = await link.follow(
    { address: address(sessionId), maxMessages: PAGE },
    signal,
    () => {},
  );
  try {
    const all = await records(link, sessionId, await feed.opening, signal);
    const result: HistoricalLine[] = [];
    for (const event of all) {
      const data = fields(event.data);
      const id = String(seq(event));
      if (event.type === "user/message" && fields(data.source).kind === "user") {
        const body = text(data.content);
        if (body) result.push({ id, role: "user", text: body });
      } else if (event.type === "assistant/message") {
        for (const [i, p] of rows(fields(data.message).content).entries()) {
          if (p.type !== "text" && p.type !== "reasoning") continue;
          const body = string(p.text);
          if (body)
            result.push({
              id: id + "-" + i,
              role: p.type === "text" ? "assistant" : "reasoning",
              text: body,
            });
        }
      }
    }
    return result;
  } finally {
    feed.close();
  }
}
function argumentsOf(source: unknown) {
  if (typeof source !== "string") return fields(source);
  try {
    return fields(JSON.parse(source));
  } catch {
    return {};
  }
}

type Questions = Extract<DirectEvent, { kind: "question" }>["questions"];
function prompts(input: Fields): Questions {
  return rows(input.questions).flatMap((q) => {
    const id = string(q.id),
      question = string(q.question);
    if (!id || !question) return [];
    const options = rows(q.options).flatMap((o) => {
      const label = string(o.label);
      return label ? [{ label, description: string(o.description) ?? label }] : [];
    });
    return [{ id, question, options }];
  });
}

export interface DshTurnOptions {
  autonomous?: boolean;
  running?: number;
  contextWindow?: number;
  goalActive?: boolean;
}

export class DshTurn {
  readonly id = NodeCrypto.randomUUID();
  readonly ended = Promise.withResolvers<void>();
  readonly questions = new Map<string, Questions>();
  readonly text = new Map<string, string>();
  private readonly attempts = new Map<string, string>();
  private readonly tools = new Map<string, { name: string; input: unknown }>();
  private readonly emit: NativeTurn["emit"];
  private readonly autonomous: boolean;
  readonly session: string;
  cursor = -1;
  active: number | undefined;
  queued: string | undefined;
  joined = false;
  stopped = false;
  admitted = false;
  finished = false;
  contextWindow: number | undefined;
  goalActive: boolean;
  running: number | undefined;
  private foreign = false;
  constructor(id: string, emit: NativeTurn["emit"], options?: DshTurnOptions) {
    this.session = id;
    this.emit = emit;
    this.autonomous = options?.autonomous ?? false;
    this.running = options?.running;
    this.contextWindow = options?.contextWindow;
    this.goalActive = options?.goalActive ?? false;
  }
  finish(status: "completed" | "interrupted" | "failed", reason?: string) {
    if (this.finished) return;
    this.finished = true;
    this.emit({ kind: "end", status, ...(reason ? { reason } : {}) });
    this.ended.resolve();
  }
  private bind(turn: number) {
    this.active = turn;
    this.emit({ kind: "started", id: this.session + ":" + turn });
  }
  private chunk(frame: Fields) {
    if (this.finished) return;
    const key = string(frame.attemptId);
    if (!key) return;
    if (frame.type === "start" && frame.turn === this.active && this.active !== undefined)
      this.attempts.set(key, String(frame.turn) + ":" + String(frame.step));
    const attempt = this.attempts.get(key);
    if (!attempt || frame.type !== "chunk") return;
    const chunk = fields(frame.chunk);
    const kind =
      chunk.type === "text-delta"
        ? "assistant"
        : chunk.type === "reasoning-delta"
          ? "reasoning"
          : null;
    if (!kind || typeof chunk.text !== "string") return;
    const item = attempt + ":" + kind;
    const body = (this.text.get(item) ?? "") + chunk.text;
    this.text.set(item, body);
    this.emit({ kind, id: item, text: body, partial: true });
  }
  frame(value: Fields) {
    if (value.type === "assistant-stream") this.chunk(fields(value.frame));
    else if (value.type === "event") this.apply(fields(value.event));
  }
  apply(event: Fields) {
    if (this.finished || seq(event) <= this.cursor) return;
    this.cursor = seq(event);
    const d = fields(event.data);
    const turn = typeof d.turn === "number" ? d.turn : undefined;
    if (event.type === "goal/change") {
      const op = string(d.operation);
      const phase = string(fields(d.goal).phase);
      if (op === "clear") this.goalActive = false;
      else if (phase) this.goalActive = phase === "active";
      return;
    }
    if (event.type === "agent/inbox/spliced") {
      const item = rows(d.inserted).find((v) => fields(v.source).rpcId === this.id);
      if (item) {
        this.admitted = true;
        this.queued = string(item.id);
        if (d.target && d.target !== "next-turn") {
          this.joined = true;
          if (this.running !== undefined && this.active === undefined) this.bind(this.running);
        }
      }
      return;
    }
    if (event.type === "user/message" && fields(d.source).rpcId === this.id) {
      this.admitted = true;
      if (this.active === undefined && (turn ?? this.running) !== undefined)
        this.bind((turn ?? this.running)!);
    }
    if (event.type === "turn/start" && turn !== undefined) {
      this.running = turn;
      if ((this.admitted || this.autonomous) && this.active === undefined) this.bind(turn);
      return;
    }
    if (event.type === "turn/end") {
      if (turn !== undefined && turn === this.active) {
        const reasonObj = fields(d.reason);
        const reasonKind = string(reasonObj.kind);
        const errorMessage = string(fields(reasonObj.error).message) ?? string(reasonObj.message);
        const status =
          this.stopped ||
          reasonKind === "aborted" ||
          reasonKind === "cancelled" ||
          reasonKind === "interrupted"
            ? "interrupted"
            : reasonKind === "error"
              ? "failed"
              : "completed";
        this.finish(status, status === "failed" ? errorMessage : undefined);
      }
      if (this.running === turn) this.running = undefined;
      return;
    }
    if (turn !== undefined && this.active === undefined && this.joined) this.bind(turn);
    if (this.active === undefined) {
      if (turn !== undefined) this.running = turn;
      if (
        this.admitted &&
        !this.foreign &&
        ["assistant/message", "tool/call", "tool/result"].includes(String(event.type))
      ) {
        this.foreign = true;
        this.emit({
          kind: "notice",
          text: "DSH is finishing the previous turn. Your message is in its queue.",
        });
      }
      return;
    }
    if (turn !== undefined && turn !== this.active) return;
    if (event.type === "assistant/message") {
      const usage = fields(d.usage);
      const total =
        typeof usage.totalTokens === "number" && usage.totalTokens > 0
          ? usage.totalTokens
          : typeof usage.inputTokens === "number"
            ? usage.inputTokens +
              (typeof usage.cacheReadTokens === "number" ? usage.cacheReadTokens : 0) +
              (typeof usage.cacheWriteTokens === "number" ? usage.cacheWriteTokens : 0)
            : 0;
      if (total > 0) {
        this.emit({
          kind: "context",
          used: total,
          ...(this.contextWindow ? { window: this.contextWindow } : {}),
        });
      }
      const blocks = rows(fields(d.message).content);
      for (const type of ["reasoning", "text"]) {
        const body = blocks
          .filter((c) => c.type === type)
          .map((c) => string(c.text))
          .join("");
        if (!body) continue;
        const kind = type === "text" ? "assistant" : "reasoning";
        const id = String(this.active) + ":" + String(d.step ?? this.cursor) + ":" + kind;
        this.text.delete(id);
        this.emit({ kind, id, text: body });
      }
    } else if (event.type === "tool/call") {
      const id = string(d.callId),
        name = string(d.name);
      if (!id || !name || this.tools.has(id)) return;
      const input = argumentsOf(d.arguments);
      this.tools.set(id, { name, input });
      this.emit({ kind: "tool", name, id, status: "running", input });
      if (name === "ask_user_question") {
        const questions = prompts(input);
        if (questions.length) {
          this.questions.set(id, questions);
          this.emit({ kind: "question", id, questions });
        }
      }
    } else if (event.type === "tool/result") {
      const message = fields(d.message);
      const id = string(message.toolCallId);
      if (!id) return;
      if (this.questions.delete(id)) this.emit({ kind: "settled", id });
      const tool = this.tools.get(id);
      this.emit({
        kind: "tool",
        name: tool?.name ?? "Tool",
        id,
        status: message.isError ? "failed" : "completed",
        input: tool?.input,
        output: text(message.content).slice(0, 20000),
      });
    }
  }
}
