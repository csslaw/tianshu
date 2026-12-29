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
  isCodexContext,
  isGuardianAssessment,
  isMachineMessage,
  RE_SYSTEM_REMINDER,
  stripCodexCitations,
} from "./almaSessions.ts";
import { record, transcript } from "./nativeReply.ts";

interface Source {
  readonly agent: HerdrAgent;
  readonly cwd: string;
  readonly home: string;
  readonly pid: number | undefined;
  readonly target: HerdrTarget;
  readonly finished: boolean;
  readonly turn: number;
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

function message(
  source: Pick<Source, "agent" | "cwd" | "target">,
  row: Record<string, unknown>,
  offset: number,
): HerdrChatMessage | null {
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
  const tool = (value: unknown): HerdrChatMessage | null =>
    typeof value === "string" && /^[\w.-]{1,96}$/.test(value)
      ? { offset, time, role: "tool", text: value }
      : null;
  if (codex && item.type !== "message") {
    return item.type === "function_call" || item.type === "custom_tool_call"
      ? tool(item.name)
      : null;
  }
  if (role === "assistant") {
    if (item.phase === "analysis" || row.isApiErrorMessage) return null;
    const text = stripCodexCitations(body(item.content, codex ? "output_text" : "text")).trim();
    if (!text && !codex)
      return tool(blocks(item.content).find((part) => part.type === "tool_use")?.name);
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

// Remember only a verified file identity, never the transcript or a client-supplied filename.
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
      if (finished ? !entry : !pid || pid < 1) return undefined;
      if (entry && pid && entry.pid !== pid) return undefined;
      const verify = !finished && (!entry || entry.turn !== turn || source.agent === "claude");
      // The screen must still be available if the OS cannot identify the log before the snapshot deadline.
      const path =
        verify && pid
          ? await transcript(
              { ...source, pid },
              AbortSignal.any([signal, AbortSignal.timeout(2500)]),
            )
          : entry?.path;
      if (!path || signal.aborted || (await NodeFSP.realpath(path)) !== path) return undefined;
      const fd = await NodeFSP.open(
        path,
        NodeFSP.constants.O_RDONLY | NodeFSP.constants.O_NOFOLLOW | NodeFSP.constants.O_NONBLOCK,
      );
      try {
        const stat = await fd.stat();
        if (!stat.isFile() || (entry && (entry.path !== path || entry.inode !== stat.ino)))
          return undefined;
        const version = entry?.version ?? NodeCrypto.randomUUID();
        if (pid && !finished && !signal.aborted) {
          this.bindings.set(key, { pid, path, inode: stat.ino, turn, version });
          if (this.bindings.size > 256) this.bindings.delete(this.bindings.keys().next().value!);
        }
        const end = Math.min(request.before ?? stat.size, stat.size);
        const revision = [version, end, stat.mtimeMs].join(":");
        if (request.revision === revision) return { revision, before: null };
        const start = Math.max(0, end - pageBytes);
        const buffer = Buffer.alloc(end - start);
        const { bytesRead } = await fd.read(buffer, 0, buffer.length, start);
        if (bytesRead !== buffer.length || signal.aborted) return undefined;
        return { revision, ...readChatPage(source, buffer, start) };
      } finally {
        await fd.close();
      }
    } catch {
      // The agent may still be starting up. A missing transcript is never replaced by terminal text.
      return undefined;
    }
  }
}
