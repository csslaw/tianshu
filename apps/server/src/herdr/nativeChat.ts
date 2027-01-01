// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFSP from "node:fs/promises";
import * as NodeCrypto from "node:crypto";
import type {
  HerdrAgent,
  HerdrChatMessage,
  HerdrConversation,
  HerdrConversationRequest,
  HerdrTarget,
} from "@t3tools/contracts";
import {
  agyUserText,
  grokUserText,
  isCodexContext,
  isGuardianAssessment,
  isMachineMessage,
  RE_SYSTEM_REMINDER,
  stripCodexCitations,
} from "./almaSessions.ts";
import { record, transcript } from "./nativeReply.ts";
import { findOpencodeSession, readOpencodeConversation } from "./opencodeChat.ts";
import type { NativeArchive } from "./archive.ts";

interface Source {
  readonly agent: HerdrAgent;
  readonly cwd: string;
  readonly home: string;
  readonly pid: number | undefined;
  readonly target: HerdrTarget;
  readonly finished: boolean;
  readonly turn: number;
  readonly title?: string | undefined;
  readonly claimedPaths?: ReadonlySet<string> | undefined;
  readonly archive?: NativeArchive;
}

const pageBytes = 1024 * 1024;
const messageLimit = 64 * 1024;
const pageLimit = 192 * 1024;

function blocks(value: unknown): ReadonlyArray<Record<string, unknown>> {
  return Array.isArray(value) ? value.map(record) : [];
}

function body(content: unknown, type: string) {
  return blocks(content)
    .flatMap((part) => (part.type === type && typeof part.text === "string" ? [part.text] : []))
    .join("\n");
}

function parseRelayOrUser(raw: string, offset: number, time: number): HerdrChatMessage | null {
  const text = raw.replace(RE_SYSTEM_REMINDER, "").trim();
  const relay = /^<hc from="(t[0-9a-z]{1,31})">([\s\S]+)<\/hc>$/.exec(text);
  if (relay?.[1] && relay[2]) return { offset, time, role: "user", text: relay[2], from: relay[1] };
  return text ? { offset, time, role: "user", text } : null;
}

function message(
  source: Pick<Source, "agent" | "cwd" | "target">,
  row: Record<string, unknown>,
  offset: number,
): HerdrChatMessage | null {
  const tool = (value: unknown): HerdrChatMessage | null =>
    typeof value === "string" && /^[\w.-]{1,96}$/.test(value)
      ? { offset, time: source.target.createdAt, role: "tool", text: value }
      : null;

  if (source.agent === "agy") {
    const parsedTime = typeof row.created_at === "string" ? Date.parse(row.created_at) : NaN;
    const time = Number.isFinite(parsedTime) ? parsedTime : source.target.createdAt;
    const floorCreatedAt = Math.floor(source.target.createdAt / 1000) * 1000;
    if (time < floorCreatedAt) return null;
    if (row.type === "USER_INPUT" && typeof row.content === "string") {
      return parseRelayOrUser(agyUserText(row.content), offset, time);
    }
    if (row.type === "PLANNER_RESPONSE") {
      const text = typeof row.content === "string" ? row.content.trim() : "";
      if (text) return { offset, time, role: "assistant", text };
      const firstTool = blocks(row.tool_calls)[0]?.name;
      const toolMsg = tool(firstTool);
      return toolMsg ? { ...toolMsg, time } : null;
    }
    return null;
  }

  if (source.agent === "grok") {
    const parsedTime = typeof row.timestamp === "string" ? Date.parse(row.timestamp) : NaN;
    const time = Number.isFinite(parsedTime) ? parsedTime : source.target.createdAt;
    if (Number.isFinite(parsedTime) && parsedTime < source.target.createdAt) return null;
    if (row.type === "user") {
      const text = grokUserText(row);
      return text ? parseRelayOrUser(text, offset, time) : null;
    }
    if (row.type === "assistant") {
      const text =
        typeof row.content === "string" ? row.content.trim() : body(row.content, "text").trim();
      if (text) return { offset, time, role: "assistant", text };
      const call = blocks(row.tool_calls)[0];
      const fnName = call?.name ?? record(call?.function).name;
      const toolMsg = tool(fnName);
      return toolMsg ? { ...toolMsg, time } : null;
    }
    return null;
  }

  if (source.agent === "pi" || source.agent === "omp") {
    const time = typeof row.timestamp === "string" ? Date.parse(row.timestamp) : NaN;
    if (!(time >= source.target.createdAt) || row.type !== "message") return null;
    const item = record(row.message);
    if (item.role === "user") {
      const raw = typeof item.content === "string" ? item.content : body(item.content, "text");
      return parseRelayOrUser(raw, offset, time);
    }
    if (item.role === "assistant") {
      const text =
        typeof item.content === "string" ? item.content.trim() : body(item.content, "text").trim();
      if (text) return { offset, time, role: "assistant", text };
      const firstTool = blocks(item.content).find((part) => part.type === "toolCall")?.name;
      const toolMsg = tool(firstTool);
      return toolMsg ? { ...toolMsg, time } : null;
    }
    return null;
  }

  if (source.agent !== "claude" && source.agent !== "codex") return null;

  const time = typeof row.timestamp === "string" ? Date.parse(row.timestamp) : NaN;
  if (!(time >= source.target.createdAt) || row.isMeta || row.isSidechain) return null;
  const codex = source.agent === "codex";
  if (
    codex
      ? row.type !== "response_item"
      : row.cwd !== source.cwd || row.isCompactSummary || row.isVisibleInTranscriptOnly
  )
    return null;
  const item = record(codex ? row.payload : row.message);
  const role = codex ? item.role : row.type;
  if (codex && item.type !== "message") {
    const toolMsg =
      item.type === "function_call" || item.type === "custom_tool_call" ? tool(item.name) : null;
    return toolMsg ? { ...toolMsg, time } : null;
  }
  if (role === "assistant") {
    if (item.phase === "analysis" || row.isApiErrorMessage) return null;
    const text = stripCodexCitations(body(item.content, codex ? "output_text" : "text")).trim();
    if (!text && !codex) {
      const toolMsg = tool(blocks(item.content).find((part) => part.type === "tool_use")?.name);
      return toolMsg ? { ...toolMsg, time } : null;
    }
    return text && !isGuardianAssessment(text) ? { offset, time, role, text } : null;
  }
  if (role !== "user") return null;
  const raw =
    !codex && typeof item.content === "string"
      ? item.content
      : body(item.content, codex ? "input_text" : "text");
  const text = raw.replace(RE_SYSTEM_REMINDER, "").trim();
  const relay = /^<hc from="(t[0-9a-z]{1,31})">([\s\S]+)<\/hc>$/.exec(text);
  if (relay?.[1] && relay[2]) return { offset, time, role, text: relay[2], from: relay[1] };
  if (
    !text ||
    text.startsWith("# AGENTS.md instructions") ||
    isMachineMessage(text) ||
    (codex && isCodexContext(text))
  )
    return null;
  return { offset, time, role, text };
}

// Cursors count file bytes, never UTF-16 characters. Ignore a final record until its newline arrives.
export function readChatPage(
  source: Pick<Source, "agent" | "cwd" | "target">,
  buffer: Buffer,
  start: number,
): Pick<HerdrConversation, "messages" | "before"> {
  const messages: HerdrChatMessage[] = [];
  let before: number | null = start || null;
  let remaining = pageLimit;
  let end = buffer.lastIndexOf(10);
  while (end > 0) {
    const prev = buffer.lastIndexOf(10, end - 1);
    if (prev < 0 && start > 0) break;
    const offset = start + prev + 1;
    let row: Record<string, unknown> | null = null;
    try {
      row = record(JSON.parse(buffer.toString("utf8", prev + 1, end)));
    } catch {
      // A CLI can truncate a record while recovering a session.
    }
    end = prev;
    if (!row) continue;
    const parsed = message(source, row, offset);
    if (!parsed) continue;
    const text =
      parsed.text.length > messageLimit
        ? parsed.text.slice(0, messageLimit).toWellFormed() + "…"
        : parsed.text;
    if (messages.length >= 120 || text.length > remaining) {
      before = messages.at(-1)?.offset ?? before;
      break;
    }
    messages.push({ ...parsed, text });
    remaining -= text.length;
  }
  if (start && before === start) {
    const first = buffer.indexOf(10);
    before = first >= 0 && first + 1 < buffer.length ? start + first + 1 : start;
  }
  return { messages: messages.reverse(), before };
}

interface Binding {
  readonly pid: number;
  readonly path: string;
  readonly inode: number;
  readonly turn: number;
  readonly version: string;
}

// A live PID binding is disposable. Only a verified native file identity can survive the service.
export class NativeChatIndex {
  private readonly bindings = new Map<string, Binding>();

  async read(
    source: Source,
    request: HerdrConversationRequest,
    signal: AbortSignal,
  ): Promise<HerdrConversation | undefined> {
    const { target, pid, finished, turn } = source;
    const key = JSON.stringify([target.coreId, target.address, target.createdAt]);
    const entry = this.bindings.get(key);
    try {
      const saved = source.archive?.find(target);
      if (source.agent === "opencode") {
        const claimedIds = new Set<string>();
        if (source.archive) {
          for (const row of source.archive.all(target.coreId).values()) {
            if (row.id !== saved?.id && row.agent === "opencode" && row.log?.id) {
              claimedIds.add(row.log.id);
            }
          }
        }
        const sessionId =
          saved?.log?.id ??
          (finished
            ? entry?.path
            : findOpencodeSession({
                home: source.home,
                cwd: source.cwd,
                createdAt: (saved?.origin ?? target).createdAt,
                title: source.title,
                claimedIds,
              }));
        if (!sessionId) return undefined;
        const version = saved?.id ?? entry?.version ?? NodeCrypto.randomUUID();
        if (pid && !finished && !signal.aborted && !saved?.log) {
          if (saved) source.archive?.pinDb(target, sessionId);
          this.bindings.set(key, { pid, path: sessionId, inode: 0, turn, version });
          if (this.bindings.size > 256) this.bindings.delete(this.bindings.keys().next().value!);
        }
        const conv = readOpencodeConversation({
          home: source.home,
          sessionId,
          version,
          fallbackTime: (saved?.origin ?? target).createdAt,
          before: request.before,
          revision: request.revision,
        });
        if (!conv || !saved || !source.archive || !conv.messages) return conv;
        const messages = source.archive.annotate(target, conv.messages);
        const first = conv.before === null && messages.find((m) => m.role === "user");
        if (first && !saved.title) source.archive.label(target, first.text);
        return { ...conv, messages };
      }
      const stored = saved?.log ? source.archive?.check(saved) : undefined;
      if (finished ? !entry && !stored : !pid || pid < 1) return undefined;
      if (entry && pid && entry.pid !== pid) return undefined;
      const claimed = new Set<string>(source.claimedPaths);
      for (const [bKey, binding] of this.bindings) {
        if (bKey !== key) claimed.add(binding.path);
      }
      if (source.archive) {
        for (const row of source.archive.all(target.coreId).values()) {
          if (row.id !== saved?.id && row.agent !== "opencode") {
            const p = source.archive.path(row);
            if (p) claimed.add(p);
          }
        }
      }
      const verify = !finished && (!entry || entry.turn !== turn || source.agent === "claude");
      // A timed-out lookup can still show a previously verified file. A conflicting result cannot.
      const observed =
        verify && pid
          ? await transcript(
              {
                ...source,
                pid,
                createdAt: (saved?.origin ?? target).createdAt,
                claimedPaths: claimed,
              },
              AbortSignal.any([signal, AbortSignal.timeout(2500)]),
            ).catch(() => undefined)
          : entry?.path;
      if (stored && observed && stored !== observed) return undefined;
      const path = observed ?? stored;
      if (!path || signal.aborted || (await NodeFSP.realpath(path)) !== path) return undefined;
      const fd = await NodeFSP.open(
        path,
        NodeFSP.constants.O_RDONLY | NodeFSP.constants.O_NOFOLLOW | NodeFSP.constants.O_NONBLOCK,
      );
      try {
        const stat = await fd.stat();
        if (
          !stat.isFile() ||
          (entry && (entry.path !== path || entry.inode !== stat.ino)) ||
          (saved?.log && (stat.ino !== saved.log.ino || stat.dev !== saved.log.dev))
        )
          return undefined;
        const version = saved?.id ?? entry?.version ?? NodeCrypto.randomUUID();
        if (pid && !finished && !signal.aborted && observed) {
          if (saved) source.archive?.pin(target, path, stat);
          this.bindings.set(key, { pid, path, inode: stat.ino, turn, version });
          if (this.bindings.size > 256) this.bindings.delete(this.bindings.keys().next().value!);
        }
        const end = Math.min(request.before ?? stat.size, stat.size);
        const revision = [version, end, stat.mtimeMs].join(":");
        if (request.revision === revision) return { revision, before: null };
        // Allow one base64-encoded 10 MiB image to straddle pages, with a hard cap for malformed logs.
        const chunks: Buffer[] = [];
        let start = end;
        let complete = false;
        while (start && !complete && chunks.length < 16) {
          const size = Math.min(pageBytes, start);
          start -= size;
          const chunk = Buffer.alloc(size);
          const { bytesRead } = await fd.read(chunk, 0, size, start);
          if (bytesRead !== size || signal.aborted) return undefined;
          const first = chunk.indexOf(10);
          complete = chunks.length ? first >= 0 : first >= 0 && first < chunk.lastIndexOf(10);
          chunks.push(chunk);
        }
        const buffer = chunks.length === 1 ? chunks[0]! : Buffer.concat(chunks.reverse());
        const page = readChatPage(
          saved ? { ...source, target: saved.origin } : source,
          buffer,
          start,
        );
        if (!saved || !source.archive || !page.messages) return { revision, ...page };
        const messages = source.archive.annotate(target, page.messages);
        const first = page.before === null && messages.find((m) => m.role === "user");
        if (first && !saved.title) source.archive.label(target, first.text);
        return { revision, ...page, messages };
      } finally {
        await fd.close();
      }
    } catch {
      // The agent may still be starting up. A missing transcript is never replaced by terminal text.
      return undefined;
    }
  }
}
