// @effect-diagnostics nodeBuiltinImport:off -- The node protocol uses abortable long reads outside the Effect runtime.
import * as NodeTimersPromises from "node:timers/promises";
import type { DirectEvent, HistoricalLine } from "../client.ts";
import { isDirectError, DirectError, fields, rows, string, type Fields } from "../value.ts";
import type { WorldCall } from "./ipc.ts";
import { RemotePrompts } from "./prompts.ts";

export interface Timeline {
  machine: string;
  resident: string;
}
function key(event: Fields) {
  return string(fields(event.place).item);
}
function contents(event: Fields) {
  return fields(event.shown === "oversized" ? event.slim : event.event);
}
function text(value: unknown): string {
  if (typeof value === "string") return value;
  return rows(value)
    .map((v) => string(v.text) ?? "")
    .join("\n");
}
function fromItem(item: Fields, id: string, partial: boolean): DirectEvent | undefined {
  const detail = fields(item.detail);
  if (item.kind === "message" || item.kind === "thinking") {
    const words = text(item.text ?? detail.text);
    if (words.trim())
      return {
        kind: item.kind === "message" ? "assistant" : "reasoning",
        id,
        text: words,
        partial,
      };
  } else if (item.kind === "tool") {
    const request = fields(detail.requested);
    const name = string(item.name) ?? string(request.name) ?? "Tool";
    const input = fields(request.input);
    if (name.endsWith("message_user") && string(input.message))
      return { kind: "assistant", id, text: String(input.message), partial };
    const output = text(fields(fields(detail.stored).block).content) || text(item.output);
    const failed =
      item.status === "failed" ||
      (fields(item.does).as === "command" && Number(fields(item.does).exit ?? 0) !== 0);
    return {
      kind: "tool",
      name,
      id,
      input,
      output: output.slice(0, 20000),
      status: partial ? "running" : failed ? "failed" : "completed",
    };
  }
  return undefined;
}

async function query(call: WorldCall, target: Timeline, request: Fields, signal: AbortSignal) {
  for (let size = 4194304; ; size /= 2) {
    try {
      return await call(
        {
          call: "timeline",
          machine: target.machine,
          request: { ...request, resident: target.resident, max_bytes: size },
        },
        signal,
      );
    } catch (error) {
      if (!isDirectError(error) || error.reason !== "too-large" || size <= 524288) throw error;
    }
  }
}

type Position = bigint | number;
const position = (n: unknown): n is Position =>
  typeof n === "bigint" || (typeof n === "number" && Number.isSafeInteger(n));
export async function page(
  call: WorldCall,
  target: Timeline,
  signal: AbortSignal,
  older?: unknown,
  limit = 400,
) {
  for (let i = 0; i < 24; i++) {
    const data = await query(
      call,
      target,
      {
        do: "page",
        from: older ? { from: "before", place: older } : { from: "latest" },
        max_events: limit,
      },
      signal,
    );
    if (data.kind !== "page") throw new DirectError({ reason: "incompatible" });
    if (!data.initializing && position(data.through) && position(data.revision))
      return {
        ...data,
        events: data.events,
        older: data.older,
        through: data.through,
        revision: data.revision,
      };
    await NodeTimersPromises.setTimeout(Math.min(125 * 2 ** i, 1500), undefined, { signal });
  }
  throw new DirectError({ reason: "timeout" });
}

async function* pages(
  call: WorldCall,
  target: Timeline,
  signal: AbortSignal,
  first?: Awaited<ReturnType<typeof page>>,
) {
  let current = first ?? (await page(call, target, signal));
  const visited = new Set<string>();
  for (;;) {
    yield current;
    if (!current.older) return;
    const id = string(fields(current.older).item);
    if (!id || visited.has(id)) throw new DirectError({ reason: "incompatible" });
    visited.add(id);
    current = await page(call, target, signal, current.older);
  }
}

export async function history(call: WorldCall, target: Timeline, signal: AbortSignal) {
  const origins = new Map<string, "host" | "delivery" | undefined>();
  const groups: HistoricalLine[][] = [];
  for await (const p of pages(call, target, signal)) {
    const group: HistoricalLine[] = [];
    for (const entry of rows(p.events)) {
      const id = key(entry);
      if (!id || origins.has(id)) continue;
      const event = contents(entry);
      const at = string(event.at);
      const record = { id, ...(at ? { at } : {}) };
      let line: HistoricalLine | undefined;
      let origin: "host" | "delivery" | undefined;
      if (
        event.event === "heard" &&
        (!event.from || fields(event.from).kind === "user") &&
        string(event.text)
      ) {
        line = { ...record, role: "user", text: String(event.text) };
        const message = fields(event.message);
        if (event.turn && event.delivery && fields(event.from).kind === "user") origin = "delivery";
        if (
          !event.turn &&
          !event.delivery &&
          !event.from &&
          string(message.id) &&
          !rows(message.images).length &&
          !rows(message.attachments).length
        )
          origin = "host";
      }
      if (event.event === "finished") {
        const item = fromItem(fields(event.item), id, false);
        if (item?.kind === "assistant" || item?.kind === "reasoning")
          line = { ...record, role: item.kind, text: item.text };
      }
      if (line) {
        origins.set(id, origin);
        group.push(line);
      }
    }
    groups.push(group);
  }
  // Claude's transcript can precede the same World delivery by a fraction of a second, even across pages.
  return groups
    .reverse()
    .flat()
    .filter((line, i, lines) => {
      const next = lines[i + 1];
      if (
        origins.get(line.id) !== "host" ||
        !next ||
        origins.get(next.id) !== "delivery" ||
        line.text !== next.text ||
        !line.at ||
        !next.at
      )
        return true;
      const elapsed = Date.parse(next.at) - Date.parse(line.at);
      return !(elapsed >= 0 && elapsed < 1000);
    });
}

export class Cursor {
  private readonly seen = new Set<string>();
  private readonly buffered: Fields[] = [];
  private through: Position | undefined;
  private revision: Position | undefined;
  private anchor: string | undefined;
  private readonly call: WorldCall;
  readonly target: Timeline;
  constructor(call: WorldCall, target: Timeline) {
    this.call = call;
    this.target = target;
  }
  private remember(entry: Fields) {
    const id = key(entry);
    if (!id || this.seen.has(id)) return;
    this.seen.add(id);
    this.anchor = id;
    if (this.seen.size > 8192) this.seen.delete(this.seen.values().next().value!);
    this.buffered.push(contents(entry));
  }
  async begin(signal: AbortSignal) {
    const data = await page(this.call, this.target, signal, undefined, 64);
    for (const entry of rows(data.events)) this.remember(entry);
    this.buffered.length = 0;
    this.through = data.through;
    this.revision = data.revision;
  }
  private async reread(signal: AbortSignal) {
    const first = await page(this.call, this.target, signal);
    const groups: Fields[][] = [];
    let located = !this.anchor;
    for await (const p of pages(this.call, this.target, signal, first)) {
      const events = rows(p.events);
      const index = this.anchor ? events.findIndex((e) => key(e) === this.anchor) : -1;
      groups.push(events.slice(index + 1));
      if (index >= 0) {
        located = true;
        break;
      }
    }
    if (!located) throw new DirectError({ reason: "unconfirmed" });
    for (const group of groups.reverse()) for (const e of group) this.remember(e);
    this.through = first.through;
    this.revision = first.revision;
  }
  private async advance(signal: AbortSignal) {
    if (this.through === undefined) return this.reread(signal);
    const data = await query(
      this.call,
      this.target,
      { do: "changes", after: this.through, max_events: 400 },
      signal,
    );
    if (data.kind === "reread") return this.reread(signal);
    if (
      data.kind !== "changes" ||
      !position(data.through) ||
      data.through < this.through ||
      (data.more && data.through === this.through)
    )
      throw new DirectError({ reason: "incompatible" });
    for (const ch of rows(data.changes)) if (ch.change === "is") this.remember(fields(ch.event));
    this.through = data.through;
    if (!this.buffered.length && !data.more) {
      if (position(data.revision)) this.revision = data.revision;
      await query(this.call, this.target, { do: "moved", after: this.revision ?? 0 }, signal);
    }
  }
  async take(signal: AbortSignal) {
    let failures = 0;
    while (!this.buffered.length) {
      signal.throwIfAborted();
      try {
        await this.advance(signal);
        failures = 0;
      } catch (error) {
        signal.throwIfAborted();
        if (
          !isDirectError(error) ||
          !["offline", "timeout"].includes(error.reason) ||
          ++failures > 8
        )
          throw error;
        await NodeTimersPromises.setTimeout(Math.min(250 * 2 ** failures, 5000), undefined, {
          signal,
        });
      }
    }
    return this.buffered.shift()!;
  }
}

export class TurnReader {
  readonly prompts = new RemotePrompts();
  private readonly output: NativeOutput;
  private readonly drafts = new Map<string, Fields>();
  private readonly completed = new Set<string>();
  private last: string | undefined;
  private readonly delivered: string | undefined;
  private readonly words: string | undefined;
  private matched = false;
  id: string | undefined;
  constructor(emit: NativeOutput, landed?: Fields, words?: string) {
    this.output = emit;
    this.delivered = string(landed?.delivery);
    this.words = words;
    this.id = string(fields(landed?.landed).turn);
    this.matched = !!this.id || words === undefined || landed?.reply === "opened";
    if (this.id) emit({ kind: "started", id: this.id });
  }
  private accept(event: Fields) {
    const turn = string(event.turn);
    if (this.id && turn && this.id !== turn) return false;
    if (!this.matched && event.event === "heard") {
      this.matched =
        this.delivered && event.delivery
          ? this.delivered === event.delivery
          : event.text === this.words;
    }
    if (!this.matched) return false;
    if (!this.id && turn) {
      this.id = turn;
      this.output({ kind: "started", id: turn });
    }
    return true;
  }
  live(event: Fields) {
    if (
      !["began", "grew", "updated"].includes(String(event.event)) ||
      !this.id ||
      event.turn !== this.id
    )
      return;
    const item = fields(event.item);
    const id = string(item.draft) ?? string(item.id) ?? string(event.item);
    if (!id || this.completed.has(id)) return;
    if (event.event === "grew") {
      const cached = this.drafts.get(id);
      if (!cached || event.part !== "text") return;
      cached.text = text(cached.text) + text(event.text);
    } else this.drafts.set(id, { ...item });
    const update = fromItem(this.drafts.get(id)!, id, true);
    if (update) this.output(update);
  }
  record(event: Fields) {
    if (
      event.event === "delivery_uncertain" &&
      (!this.delivered || this.delivered === event.delivery)
    )
      throw new DirectError({ reason: "unconfirmed" });
    if (!this.accept(event)) return false;
    if (event.event === "changed") this.prompts.receive(fields(event.change), this.output);
    if (event.event === "finished") {
      const item = fields(event.item);
      const id = string(item.draft) ?? string(item.id);
      if (id && !this.completed.has(id)) {
        this.completed.add(id);
        this.drafts.delete(id);
        const update = fromItem(item, id, false);
        if (update?.kind === "assistant") this.last = update.text;
        if (update) this.output(update);
      }
    }
    if (event.event === "context" && typeof event.used === "number")
      this.output({
        kind: "context",
        used: event.used,
        ...(typeof event.window === "number" ? { window: event.window } : {}),
      });
    if (event.event !== "turn_ended") return false;
    const end = fields(event.end);
    const last = string(end.last_message);
    if (last && last.trim() !== this.last?.trim())
      this.output({ kind: "assistant", id: "last", text: last });
    const status =
      end.how === "completed" ? "completed" : end.how === "interrupted" ? "interrupted" : "failed";
    const reason =
      status === "failed"
        ? (string(fields(end.error).message) ??
          string(end.error) ??
          string(end.reason) ??
          string(end.message))
        : undefined;
    this.output({ kind: "end", status, ...(reason ? { reason } : {}) });
    return true;
  }
}
type NativeOutput = (event: DirectEvent) => void;
