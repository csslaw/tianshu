// @effect-diagnostics nodeBuiltinImport:off
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import { HerdrMessage, type HerdrAgent } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import {
  agyUserText,
  grokProjectOf,
  grokUserText,
  lastAssistantText,
  parseClaudeSessionFile,
  parseLsofOpenRollouts,
  parseLsofPresence,
  parseRolloutMeta,
  piSessionDirName,
  piSessionFileName,
  ompSessionDirName,
  stripCodexCitations,
} from "./almaSessions.ts";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";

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
  readonly createdAt?: number | undefined;
  readonly claimedPaths?: ReadonlySet<string> | undefined;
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

async function descendantPids(rootPid: number, signal: AbortSignal): Promise<number[]> {
  const result = [rootPid];
  try {
    const { stdout } = await execFile("/bin/ps", ["-eo", "pid=,ppid="], {
      signal,
      encoding: "utf8",
      timeout: 3000,
      maxBuffer: 256 * 1024,
    });
    const children = new Map<number, number[]>();
    for (const line of stdout.split("\n")) {
      const match = /^\s*(\d+)\s+(\d+)\s*$/.exec(line);
      if (!match?.[1] || !match[2]) continue;
      const pid = Number(match[1]);
      const ppid = Number(match[2]);
      if (!Number.isInteger(pid) || !Number.isInteger(ppid)) continue;
      const list = children.get(ppid) ?? [];
      list.push(pid);
      children.set(ppid, list);
    }
    const queue: Array<{ pid: number; depth: number }> = [{ pid: rootPid, depth: 0 }];
    const seen = new Set<number>([rootPid]);
    while (queue.length && result.length < 32) {
      const current = queue.shift()!;
      if (current.depth >= 4) continue;
      for (const child of children.get(current.pid) ?? []) {
        if (seen.has(child)) continue;
        seen.add(child);
        result.push(child);
        queue.push({ pid: child, depth: current.depth + 1 });
        if (result.length >= 32) break;
      }
    }
  } catch {
    // Fall back to the root PID only.
  }
  return result;
}

async function isRegularRealFile(file: string): Promise<boolean> {
  try {
    const stat = await NodeFSP.lstat(file);
    return stat.isFile() && (await NodeFSP.realpath(file)) === file;
  } catch {
    return false;
  }
}

async function lsofForPids(pids: readonly number[], signal: AbortSignal): Promise<string> {
  if (!pids.length) return "";
  const { stdout } = await execFile(
    "/usr/sbin/lsof",
    ["-nP", "-a", "-p", pids.join(","), "-d", "0-999", "-Fpn"],
    { signal, encoding: "utf8", timeout: 8000, maxBuffer: 512 * 1024 },
  );
  return stdout;
}

function lsofOpenPaths(stdout: string): string[] {
  const paths: string[] = [];
  for (const line of stdout.split("\n")) {
    if (line.startsWith("n") && line.length > 1) paths.push(line.slice(1));
  }
  return paths;
}

async function newestUnclaimed(
  candidates: ReadonlyArray<{ readonly file: string; readonly at: number }>,
  claimed?: ReadonlySet<string>,
): Promise<string | null> {
  const sorted = candidates
    .filter((entry) => !claimed?.has(entry.file))
    .toSorted((a, b) => b.at - a.at);
  for (const entry of sorted) {
    if (await isRegularRealFile(entry.file)) return entry.file;
  }
  return null;
}

export async function transcript(
  job: Pick<Assignment, "agent" | "pid" | "home" | "cwd" | "createdAt" | "claimedPaths">,
  signal: AbortSignal,
) {
  const { agent, pid, home, cwd, createdAt = 0, claimedPaths } = job;
  if (agent === "opencode" || agent === "amp" || agent === "devin" || agent === "hermes") {
    return null;
  }
  if (agent === "claude") {
    // A CLI profile can share the sessions directory. The individual PID and log files must be regular files.
    const sessions = await NodeFSP.realpath(NodePath.join(home, "sessions"));
    const raw = await readChunk(NodePath.join(sessions, String(pid) + ".json"), 65536, "head");
    const live = raw ? parseClaudeSessionFile(raw) : null;
    const id = live?.sessionId;
    if (live?.cwd !== cwd || typeof id !== "string" || !/^[\w-]{8,128}$/.test(id)) return null;
    return NodePath.join(home, "projects", cwd.replace(/[^A-Za-z0-9]/g, "-"), id + ".jsonl");
  }
  if (agent === "codex") {
    const stdout = await lsofForPids([pid], signal);
    return codexTranscript(job, stdout);
  }
  if (agent === "agy") {
    try {
      const pids = await descendantPids(pid, signal);
      const stdout = await lsofForPids(pids, signal);
      const locks = parseLsofPresence(stdout, (file) => {
        try {
          return NodeFS.statSync(file).mtimeMs;
        } catch {
          return 0;
        }
      });
      for (const candidatePid of pids) {
        const convId = locks.get(String(candidatePid));
        if (!convId) continue;
        const direct = NodePath.join(
          home,
          "brain",
          convId,
          ".system_generated",
          "logs",
          "transcript.jsonl",
        );
        if (await isRegularRealFile(direct)) return direct;
      }
      // Also inspect lock file parent dirs inside the same .gemini root.
      const geminiRoot = NodePath.dirname(home);
      for (const openPath of lsofOpenPaths(stdout)) {
        const match = /[\\/]presence[\\/]([0-9a-f-]{36})\.lock$/i.exec(openPath);
        if (!match?.[1]) continue;
        const appData = NodePath.dirname(NodePath.dirname(openPath));
        if (NodePath.dirname(appData) !== geminiRoot) continue;
        const file = NodePath.join(
          appData,
          "brain",
          match[1].toLowerCase(),
          ".system_generated",
          "logs",
          "transcript.jsonl",
        );
        if (await isRegularRealFile(file)) return file;
      }
    } catch {
      // Fall through to mtime fallback when lsof is unavailable or shared server holds the lock.
    }
    const brainDir = NodePath.join(home, "brain");
    const since = Math.max(0, createdAt - 2000);
    const candidates: Array<{ file: string; at: number }> = [];
    try {
      for (const entry of await NodeFSP.readdir(brainDir, { withFileTypes: true })) {
        if (!entry.isDirectory() || !/^[a-f0-9-]{36}$/i.test(entry.name)) continue;
        const file = NodePath.join(
          brainDir,
          entry.name,
          ".system_generated",
          "logs",
          "transcript.jsonl",
        );
        const stat = await NodeFSP.lstat(file).catch(() => null);
        if (stat?.isFile() && stat.mtimeMs >= since) {
          candidates.push({ file, at: stat.mtimeMs });
        }
      }
    } catch {
      return null;
    }
    return newestUnclaimed(candidates, claimedPaths);
  }
  if (agent === "grok") {
    const sessionsRoot = NodePath.join(home, "sessions");
    const projectsRoot = NodePath.join(home, "agent-host", "projects");
    try {
      const pids = await descendantPids(pid, signal);
      const stdout = await lsofForPids(pids, signal);
      for (const openPath of lsofOpenPaths(stdout)) {
        if (
          (openPath.startsWith(sessionsRoot + NodePath.sep) &&
            openPath.endsWith(NodePath.sep + "chat_history.jsonl")) ||
          (openPath.startsWith(projectsRoot + NodePath.sep) && openPath.endsWith(".jsonl"))
        ) {
          if (!claimedPaths?.has(openPath) && (await isRegularRealFile(openPath))) return openPath;
        }
      }
    } catch {
      // Fall through to directory discovery.
    }
    const since = Math.max(0, createdAt - 2000);
    const candidates: Array<{ file: string; at: number }> = [];
    const encodedDir = NodePath.join(sessionsRoot, encodeURIComponent(cwd));
    try {
      for (const entry of await NodeFSP.readdir(encodedDir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const file = NodePath.join(encodedDir, entry.name, "chat_history.jsonl");
        const stat = await NodeFSP.lstat(file).catch(() => null);
        if (stat?.isFile() && stat.mtimeMs >= since) {
          candidates.push({ file, at: stat.mtimeMs });
        }
      }
    } catch {
      // Continue checking agent-host layout.
    }
    try {
      for (const projectEntry of await NodeFSP.readdir(projectsRoot, { withFileTypes: true })) {
        if (!projectEntry.isDirectory() || !grokProjectOf(projectEntry.name, cwd)) continue;
        const transcriptsDir = NodePath.join(projectsRoot, projectEntry.name, "agent-transcripts");
        for (const sess of await NodeFSP.readdir(transcriptsDir, { withFileTypes: true }).catch(
          () => [],
        )) {
          if (!sess.isDirectory()) continue;
          const file = NodePath.join(transcriptsDir, sess.name, sess.name + ".jsonl");
          const stat = await NodeFSP.lstat(file).catch(() => null);
          if (stat?.isFile() && stat.mtimeMs >= since) {
            candidates.push({ file, at: stat.mtimeMs });
          }
        }
      }
    } catch {
      // No agent-host sessions directory.
    }
    return newestUnclaimed(candidates, claimedPaths);
  }
  // pi / omp
  const sessionsRoot = NodePath.join(home, "agent", "sessions");
  try {
    const pids = await descendantPids(pid, signal);
    const stdout = await lsofForPids(pids, signal);
    for (const openPath of lsofOpenPaths(stdout)) {
      if (openPath.startsWith(sessionsRoot + NodePath.sep) && openPath.endsWith(".jsonl")) {
        if (!claimedPaths?.has(openPath) && (await isRegularRealFile(openPath))) return openPath;
      }
    }
  } catch {
    // Fall through to directory discovery.
  }
  const real = (value: string) => {
    try {
      return NodeFS.realpathSync(value);
    } catch {
      return NodePath.resolve(value);
    }
  };
  const dirName =
    agent === "omp"
      ? ompSessionDirName(real(cwd), real(NodePath.dirname(home)), real(NodeOS.tmpdir()))
      : piSessionDirName(cwd);
  const folder = NodePath.join(sessionsRoot, dirName);
  const since = Math.max(0, createdAt - 5000);
  const candidates: Array<{ file: string; at: number }> = [];
  try {
    for (const name of await NodeFSP.readdir(folder)) {
      const parsed = piSessionFileName(name);
      if (!parsed || parsed.at < since) continue;
      candidates.push({ file: NodePath.join(folder, name), at: parsed.at });
    }
  } catch {
    return null;
  }
  return newestUnclaimed(candidates, claimedPaths);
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

function extractTextContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map(record)
    .flatMap((part) => (part.type === "text" && typeof part.text === "string" ? [part.text] : []))
    .join("\n");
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
    let row: Record<string, unknown>;
    try {
      row = record(JSON.parse(line));
    } catch {
      continue;
    }
    if (job.agent === "agy") {
      const timestamp = typeof row.created_at === "string" ? Date.parse(row.created_at) : NaN;
      if (!(timestamp >= job.since)) continue;
      if (row.type === "USER_INPUT" && typeof row.content === "string") {
        matched = agyUserText(row.content) === job.prompt;
        result = null;
      } else if (row.type === "PLANNER_RESPONSE" && matched) {
        const hasTools = Array.isArray(row.tool_calls) && row.tool_calls.length > 0;
        if (!hasTools && typeof row.content === "string") {
          result = row.content.trim() || null;
        } else {
          result = null;
        }
      }
      continue;
    }
    if (job.agent === "grok") {
      if (typeof row.timestamp === "string") {
        const timestamp = Date.parse(row.timestamp);
        if (Number.isFinite(timestamp) && timestamp < job.since) continue;
      }
      if (row.type === "user") {
        const text = grokUserText(row);
        if (text !== null) {
          matched = text === job.prompt;
          result = null;
        }
      } else if (row.type === "assistant" && matched) {
        const hasTools = Array.isArray(row.tool_calls) && row.tool_calls.length > 0;
        if (hasTools) {
          result = null;
        } else {
          const text = extractTextContent(row.content).trim();
          result = text || null;
        }
      }
      continue;
    }
    const timestamp = typeof row.timestamp === "string" ? Date.parse(row.timestamp) : NaN;
    if (!(timestamp >= job.since)) continue;
    if (job.agent === "pi" || job.agent === "omp") {
      if (row.type !== "message") continue;
      const message = record(row.message);
      if (message.role === "user") {
        matched = extractTextContent(message.content).trim() === job.prompt;
        result = null;
      } else if (message.role === "assistant" && matched) {
        const stopReason = message.stopReason;
        if (stopReason === "toolUse" || stopReason === "error" || stopReason === "aborted") {
          result = null;
        } else {
          result = extractTextContent(message.content).trim() || null;
        }
      }
      continue;
    }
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
    } else if (job.agent === "codex") {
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
