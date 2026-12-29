/* Generated from yetone/alma 9d6f6b4d6658734e93ef29c85745adc59ebc629b · electron/herdr/{claude-session,codex-session,transcript,restart}.ts
MIT License

Copyright (c) 2025-2026 yetone

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
*/

export function parseClaudeSessionFile(text: string): Record<string, unknown> | null {
  const object = (v: unknown) =>
    v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  try {
    return object(JSON.parse(text));
  } catch {
    /* torn: read its first object */
  }
  const from = text.indexOf("{");
  if (from < 0) return null;
  let depth = 0;
  let quoted = false;
  for (let i = from; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === "\\") i++;
      else if (ch === '"') quoted = false;
    } else if (ch === '"') quoted = true;
    else if (ch === "{" || ch === "[") depth++;
    else if ((ch === "}" || ch === "]") && --depth === 0) {
      try {
        return object(JSON.parse(text.slice(from, i + 1)));
      } catch {
        return null;
      }
    }
  }
  return null;
}

interface Rollout {
  id: string;
  cwd: string;
  started: number;
  /** When the file was last written. */
  written?: number;
  /** Begun by the Codex TUI itself, not by an ACP client or Codex Desktop. */
  tui?: boolean;
  /** Begun by `codex exec`, which never runs in a pane. */
  exec?: boolean;
  /** A thread Codex runs beside the chat: its approval reviewer (guardian), a spawned subagent, memory consolidation. */
  side?: boolean;
  /** Its rollout file. */
  file?: string;
}

function isSideThread(source: unknown, threadSource: unknown): boolean {
  if (source && typeof source === "object" && ("subagent" in source || "internal" in source))
    return true;
  return (
    threadSource === "subagent" ||
    threadSource === "guardian_review" ||
    threadSource === "memory_consolidation"
  );
}

export function parseRolloutMeta(text: string): Rollout | null {
  try {
    const line = JSON.parse(text) as { type?: string; payload?: Record<string, unknown> };
    const p = line.payload;
    if (line.type !== "session_meta" || !p) return null;
    const originator = typeof p.originator === "string" ? p.originator : null;
    const id = typeof p.id === "string" ? p.id : null;
    const cwd = typeof p.cwd === "string" ? p.cwd : null;
    const started = typeof p.timestamp === "string" ? Date.parse(p.timestamp) : NaN;
    if (!id || !cwd || !Number.isFinite(started)) return null;
    const side = isSideThread(p.source, p.thread_source);
    return {
      id,
      cwd,
      started,
      // Before Codex named its TUI codex-tui, the TUI wrote codex_cli_rs.
      tui:
        p.source !== "exec" &&
        (originator === null ||
          originator.startsWith("codex-tui") ||
          originator === "codex_cli_rs"),
      exec: (originator?.startsWith("codex_exec") ?? false) || p.source === "exec",
      ...(side ? { side } : {}),
    };
  } catch {
    return null;
  }
}

function isRollout(file: string): boolean {
  return /\/sessions\/.*\/rollout-[^/]*\.jsonl$/.test(file);
}

export function parseLsofOpenRollouts(text: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  let pid = "";
  for (const line of text.split("\n")) {
    if (line.startsWith("p")) pid = line.slice(1);
    else if (line.startsWith("n") && pid && isRollout(line.slice(1)))
      out.set(pid, [...(out.get(pid) ?? []), line.slice(1)]);
  }
  return out;
}

interface FlagTable {
  /** Flags that take one value. */
  value: string[];
  /** Flags that take every value up to the next flag. */
  variadic: string[];
  /** Flags that take no value, so a word after one is the prompt. */
  bool: string[];
  /** Session flags, dropped: the restart picks the session itself. */
  dropBool: string[];
  dropValue: string[];
  /** A subcommand that opens a session, dropped with its words (codex resume <id>). */
  dropSub?: string[];
}

const FLAGS: Record<"codex", FlagTable> = {
  codex: {
    value: [
      "-m",
      "--model",
      "-c",
      "--config",
      "-p",
      "--profile",
      "-s",
      "--sandbox",
      "-a",
      "--ask-for-approval",
      "-C",
      "--cd",
      "--local-provider",
      "--add-dir",
      "--enable",
      "--disable",
      "--env",
      "--remote",
      "--remote-auth-token-env",
    ],
    variadic: ["-i", "--image"],
    bool: [
      "--yolo",
      "--dangerously-bypass-approvals-and-sandbox",
      "--full-auto",
      "--search",
      "--oss",
      "--no-alt-screen",
      "--no-daemon",
      "--approve-for-me",
      "--dangerously-bypass-hook-trust",
      "--strict-config",
      "--cloud",
    ],
    // --worktree makes another worktree, and `codex resume` refuses it.
    dropBool: ["--last", "--all", "--include-non-interactive", "--worktree"],
    dropValue: [],
    dropSub: ["resume", "fork"],
  },
};

function keptFlags(agent: "codex", argv: string[]): string[] {
  const t = FLAGS[agent];
  const names: string[] = [agent];
  const self = argv.findIndex((a) => names.includes(a.split("/").pop() ?? ""));
  const words = self >= 0 ? argv.slice(self + 1) : [];
  const out: string[] = [];
  const isFlag = (w: string) => w.startsWith("-") && w !== "-";
  // A word that can be a flag's value though the flag isn't known to take
  // one (or how many): never the subcommand that opens a session. `codex
  // --no-daemon resume <id>` kept "resume" as --no-daemon's value, and the
  // next start ran `codex --no-daemon resume resume <id>` (X: @Xiao_mig).
  const value = (i: number) =>
    i < words.length && !isFlag(words[i]!) && !t.dropSub?.includes(words[i]!);
  for (let i = 0; i < words.length; i++) {
    const w = words[i]!;
    if (w === "--") break; // what follows is the prompt
    if (!isFlag(w)) {
      if (t.dropSub?.includes(w)) {
        while (i + 1 < words.length && !isFlag(words[i + 1]!)) i++;
      }
      continue; // a prompt, or what's left of a dropped subcommand
    }
    const [name, inline] = w.includes("=") ? [w.slice(0, w.indexOf("=")), true] : [w, false];
    if (name === "-r" || name === "--resume") {
      // An optional session id after it.
      if (!inline && i + 1 < words.length && !isFlag(words[i + 1]!)) i++;
      continue;
    }
    if (t.dropBool.includes(name)) continue;
    if (t.dropValue.includes(name)) {
      if (!inline) i++;
      continue;
    }
    out.push(w);
    if (inline || t.bool.includes(name)) continue;
    if (t.variadic.includes(name)) {
      while (value(i + 1)) out.push(words[++i]!);
    } else if (t.value.includes(name) || value(i + 1)) {
      // A flag we don't know is taken to have a value when a word follows.
      if (i + 1 < words.length) out.push(words[++i]!);
    }
  }
  return out;
}

export function resumeArgs(agent: "codex" | "claude", flags: string[], session: string): string[] {
  if (agent === "codex") {
    // Codex brings back the chat's own folders, and refuses --add-dir on
    // resume, so the chat would not open (openai/codex#69148).
    const kept = keptFlags(agent, [agent, ...flags]);
    return [
      ...kept.filter(
        (arg, i) =>
          arg !== "--add-dir" && !arg.startsWith("--add-dir=") && kept[i - 1] !== "--add-dir",
      ),
      "resume",
      session,
    ];
  }
  return [...flags, "--resume", session];
}

const RE_CODEX_MEM_CITATION = /<oai-mem-citation>[\s\S]*?<\/oai-mem-citation>/g;

const RE_LEADING_TAG = /^\s*<([a-z][a-z0-9_-]*)[\s>]/;

export const RE_SYSTEM_REMINDER = /<system-reminder>[\s\S]*?<\/system-reminder>/g;

export function isMachineMessage(text: string): boolean {
  const m = RE_LEADING_TAG.exec(text);
  return !!m && m[1] !== "pasted_content" && text.includes(`</${m[1]}>`);
}

export function isCodexContext(text: string): boolean {
  const m = /^\s*<([a-z][a-z0-9_]*)>/.exec(text);
  if (m && text.includes(`</${m[1]}>`)) return true;
  // The history Codex rebuilds for its approval reviewer, written as plain
  // prose: no XML wrapper, but never something the user typed.
  const head = text.trimStart();
  return (
    head.startsWith("The following is the Codex agent history") ||
    text.includes(">>> RETAINED USER INSTRUCTIONS START")
  );
}

export function isGuardianAssessment(text: string): boolean {
  let t = text.trim();
  const fence = /^```(?:json)?\s*\n([\s\S]*?)\n?```$/.exec(t);
  if (fence) t = fence[1]!.trim();
  if (!t.startsWith("{") || !t.endsWith("}") || !t.includes('"risk_level"')) return false;
  try {
    const o = JSON.parse(t) as Record<string, unknown>;
    return (
      !!o &&
      typeof o === "object" &&
      "risk_level" in o &&
      ("outcome" in o || "user_authorization" in o || "rationale" in o)
    );
  } catch {
    return false;
  }
}

export function stripCodexCitations(text: string): string {
  return text.replace(RE_CODEX_MEM_CITATION, "");
}

export function lastAssistantText(lines: readonly string[]): string {
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = (lines[i] ?? "").trim();
    if (!line.startsWith("{") || !line.includes('"assistant"')) continue;
    try {
      const rec = JSON.parse(line) as { type?: string; message?: { content?: unknown } };
      if (rec.type !== "assistant" || !Array.isArray(rec.message?.content)) continue;
      const text = (rec.message.content as { type?: string; text?: string }[])
        .filter((b) => b.type === "text" && typeof b.text === "string")
        .map((b) => b.text)
        .join("\n")
        .trim();
      if (text) return text;
    } catch {
      // A line cut by the read window, or not JSON.
    }
  }
  return "";
}
