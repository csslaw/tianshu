// @effect-diagnostics nodeBuiltinImport:off
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import { HerdrMessage, type HerdrAgent } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import {
  lastAssistantText,
  parseClaudeSessionFile,
  parseLsofOpenRollouts,
  parseRolloutMeta,
  stripCodexCitations,
} from "./almaSessions.ts";

const execFile = NodeUtil.promisify(NodeChildProcess.execFile);
const validMessage = Schema.is(HerdrMessage);
const limit = 2 * 1024 * 1024;

interface Assignment {
  readonly agent: HerdrAgent;
  readonly home: string;
  readonly pid: number;
  readonly cwd: string;
  readonly prompt: string;
  readonly since: number;
}

async function readChunk(file: string, max: number, part: "head" | "tail") {
  if ((await NodeFSP.realpath(file)) !== file) return null;
  const fd = await NodeFSP.open(
    file,
    NodeFSP.constants.O_RDONLY | NodeFSP.constants.O_NOFOLLOW | NodeFSP.constants.O_NONBLOCK,
  );
  try {
    const stat = await fd.stat();
    if (!stat.isFile()) return null;
    const length = Math.min(stat.size, max);
    const buffer = Buffer.alloc(length);
    const { bytesRead } = await fd.read(
      buffer,
      0,
      length,
      part === "head" ? 0 : stat.size - length,
    );
    if (bytesRead !== length) return null;
    return buffer.toString("utf8");
  } finally {
    await fd.close();
  }
}

export async function transcript(
  job: Pick<Assignment, "agent" | "pid" | "home" | "cwd">,
  signal: AbortSignal,
) {
  const { agent, pid, home, cwd } = job;
  if (agent === "claude") {
    // A CLI profile can share the sessions directory. The individual PID and log files must be regular files.
    const sessions = await NodeFSP.realpath(NodePath.join(home, "sessions"));
    const raw = await readChunk(NodePath.join(sessions, String(pid) + ".json"), 65536, "head");
    const live = raw ? parseClaudeSessionFile(raw) : null;
    const id = live?.sessionId;
    if (live?.cwd !== cwd || typeof id !== "string" || !/^[\w-]{8,128}$/.test(id)) return null;
    return NodePath.join(home, "projects", cwd.replace(/[^A-Za-z0-9]/g, "-"), id + ".jsonl");
  }
  const { stdout } = await execFile(
    "/usr/sbin/lsof",
    ["-nP", "-a", "-p", String(pid), "-d", "0-999", "-Fpn"],
    { signal, encoding: "utf8", timeout: 8000, maxBuffer: 512 * 1024 },
  );
  return codexTranscript(job, stdout);
}

export async function codexTranscript(
  { home, pid, cwd }: Pick<Assignment, "home" | "pid" | "cwd">,
  stdout: string,
) {
  const root = NodePath.join(home, "sessions");
  const candidates = new Set(
    (parseLsofOpenRollouts(stdout).get(String(pid)) ?? []).filter((file) =>
      /^\d{4}\/\d{2}\/\d{2}\/rollout-[\w-]+\.jsonl$/.test(NodePath.relative(root, file)),
    ),
  );
  // A CLI process can also hold reviewer, memory and subagent rollouts.
  if (candidates.size > 32) return null;
  let found: string | null = null;
  for (const file of candidates) {
    const head = await readChunk(file, 512 * 1024, "head");
    if (!head?.includes("\n")) return null;
    const meta = parseRolloutMeta(head.slice(0, head.indexOf("\n")));
    if (!meta) return null;
    if (meta.side) continue;
    if (
      found ||
      !meta.tui ||
      meta.exec ||
      meta.cwd !== cwd ||
      !file.endsWith("-" + meta.id + ".jsonl")
    )
      return null;
    found = file;
  }
  return found;
}

export function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

// A missing or interrupted turn must never fall back to an older successful answer.
export function matchingReply(
  job: Pick<Assignment, "agent" | "prompt" | "since" | "cwd">,
  tail: string,
): string | null {
  let matched = false;
  let result: string | null = null;
  let turn: string | null = null;
  for (const line of tail.split("\n")) {
    if (!line.startsWith("{")) continue;
    const row = record(JSON.parse(line));
    const timestamp = typeof row.timestamp === "string" ? Date.parse(row.timestamp) : NaN;
    if (!(timestamp >= job.since)) continue;
    if (job.agent === "claude") {
      if (row.cwd !== job.cwd || row.isSidechain || row.isMeta) continue;
      const message = record(row.message);
      if (row.type === "user" && typeof message.content === "string") {
        matched = message.content === job.prompt;
        result = null;
      } else if (row.type === "assistant" && matched) {
        result =
          message.stop_reason === "end_turn" && !row.isApiErrorMessage
            ? lastAssistantText([line])
            : null;
      }
    } else {
      const p = record(row.payload);
      if (row.type === "event_msg" && p.type === "task_started") {
        turn = typeof p.turn_id === "string" ? p.turn_id : null;
        matched = false;
        result = null;
      }
      if (row.type === "response_item" && p.type === "message" && p.role === "user") {
        const items = Array.isArray(p.content) ? p.content : [];
        matched = items.length === 1 && record(items[0]).text === job.prompt;
      }
      if (
        row.type === "event_msg" &&
        p.type === "task_complete" &&
        turn &&
        p.turn_id === turn &&
        matched &&
        typeof p.last_agent_message === "string"
      ) {
        result = stripCodexCitations(p.last_agent_message).trim();
      }
    }
  }
  return matched && validMessage(result) && !/<\/?hc\b/i.test(result) ? result : null;
}

export async function nativeReply(job: Assignment, signal: AbortSignal) {
  try {
    const path = await transcript(job, signal);
    if (!path) return null;
    const result = async () => {
      const text = await readChunk(path, limit, "tail");
      return text ? matchingReply(job, text) : null;
    };
    if ((await NodeFSP.realpath(path)) !== path) return null;
    // The CLI can report done before its final JSONL batch reaches disk.
    const stop = new AbortController();
    const events = NodeFSP.watch(path, {
      signal: AbortSignal.any([signal, stop.signal, AbortSignal.timeout(2500)]),
    });
    try {
      const next = () => events.next().catch(() => null);
      let pending = next();
      for (;;) {
        const answer = await result();
        if (answer) return answer;
        const event = await pending;
        if (!event || event.done || event.value.eventType !== "change") return null;
        pending = next();
      }
    } finally {
      stop.abort();
    }
  } catch {
    // The native log can be unavailable, rotated or mid-write. Do not log the contents.
    return null;
  }
}
