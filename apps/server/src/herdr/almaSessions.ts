// @effect-diagnostics nodeBuiltinImport:off

/* Generated from yetone/alma 9d6f6b4d6658734e93ef29c85745adc59ebc629b · electron/herdr/{claude-session,codex-session,agy-session,pi-session,grok-history,opencode-history,transcript,restart}.ts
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

import * as NodePath from "node:path";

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

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function presenceConversation(file: string): string | null {
  const m = /[\\/]presence[\\/]([^\\/]+)\.lock$/.exec(file);
  return m && UUID.test(m[1]!) ? m[1]!.toLowerCase() : null;
}

export function parseLsofPresence(
  text: string,
  writtenAt: (file: string) => number = () => 0,
): Map<string, string> {
  const best = new Map<string, { id: string; at: number }>();
  let pid = "";
  for (const line of text.split("\n")) {
    if (line.startsWith("p")) pid = line.slice(1);
    else if (line.startsWith("n") && pid) {
      const file = line.slice(1);
      const id = presenceConversation(file);
      if (!id) continue;
      const at = writtenAt(file);
      const had = best.get(pid);
      if (!had || at > had.at) best.set(pid, { id, at });
    }
  }
  return new Map([...best].map(([pid, v]) => [pid, v.id]));
}

interface PiSessionFile {
  id: string;
  /** When the session began, from the file's name. */
  at: number;
  name: string;
}

export function ompSessionDirName(
  cwd: string,
  home: string,
  tmp: string,
  paths: typeof NodePath.posix = NodePath,
): string {
  const under = (root: string): string | null => {
    const rel = paths.relative(root, cwd);
    return rel === "" || (!rel.startsWith("..") && !paths.isAbsolute(rel)) ? rel : null;
  };
  const named = (prefix: string, rel: string): string => {
    const e = rel.replace(/[/\\:]/g, "-");
    return e ? (prefix.endsWith("-") ? prefix + e : `${prefix}-${e}`) : prefix;
  };
  const inTmp = under(tmp);
  if (inTmp !== null) return named("-tmp", inTmp);
  const inHome = under(home);
  if (inHome !== null) return named("-", inHome);
  return `--${cwd.replace(/^[/\\]/, "").replace(/[/\\:]/g, "-")}--`;
}

export function piSessionDirName(cwd: string): string {
  return `--${cwd.replace(/^[/\\]/, "").replace(/[/\\:]/g, "-")}--`;
}

export function piSessionFileName(n: string): PiSessionFile | null {
  const m = n.match(/^(\d{4}-\d\d-\d\d)T(\d\d)-(\d\d)-(\d\d)-(\d{3})Z_([\w-]+)\.jsonl$/);
  return m
    ? { id: m[6]!, at: Date.parse(`${m[1]}T${m[2]}:${m[3]}:${m[4]}.${m[5]}Z`), name: n }
    : null;
}

function obj(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

function str(v: unknown): string {
  return typeof v === "string" ? v : "";
}

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((c) => obj(c))
    .map((c) =>
      c.type === "text"
        ? str(c.text)
        : c.type === "image_url" || c.type === "image"
          ? "[image]"
          : "",
    )
    .filter(Boolean)
    .join("\n");
}

const QUERY = /<user_query>\n?([\s\S]*?)\n?<\/user_query>/;

const REMINDER = /<system-reminder>[\s\S]*?<\/system-reminder>/g;

export function grokUserText(o: Record<string, unknown>): string | null {
  if (o.synthetic_reason) return null;
  const raw = textOf(o.content);
  const q = QUERY.exec(raw);
  if (q) return q[1]!.trim() || null;
  if (/^\s*<user_info>/.test(raw)) return null;
  const t = raw.replace(REMINDER, "").trim();
  return t || null;
}

export function grokProjectOf(
  name: string,
  cwd: string,
  platform: NodeJS.Platform = NodePath.sep === "\\" ? "win32" : "darwin",
): boolean {
  let slug = cwd.replace(/[^a-zA-Z0-9]+/g, "-").replace(/^-|-$/g, "");
  if (!slug || !name) return false;
  if (platform === "win32") {
    name = name.toLowerCase();
    slug = slug.toLowerCase();
  }
  if (name === slug) return true;
  if (slug.length <= 60 || name.length > 60) return false;
  const cut = /^(.{40,})-[0-9a-f]{7}$/.exec(name);
  return !!cut && slug.startsWith(cut[1]!);
}

export function opencodeTitleMatches(
  paneTitle: string | null | undefined,
  sessionTitle: string | null | undefined,
): boolean {
  if (!paneTitle || !sessionTitle) return false;
  const trimmed = paneTitle.trim();
  if (!trimmed.startsWith("OC | ")) return false;
  const want = trimmed.slice(5).trim();
  const have = sessionTitle.trim();
  if (!want || !have) return false;
  if (want.endsWith("…")) {
    const prefix = want.slice(0, -1);
    return prefix.length > 0 && have.startsWith(prefix);
  }
  if (want.endsWith("...")) {
    const prefix = want.slice(0, -3);
    return prefix.length > 0 && have.startsWith(prefix);
  }
  return have === want;
}

export function opencodeWinDir(cwd: string): string {
  let d = cwd.trim().replace(/\//g, "\\");
  if (d.startsWith("\\\\?\\UNC\\")) d = `\\\\${d.slice(8)}`;
  else if (d.startsWith("\\\\?\\")) d = d.slice(4);
  d = NodePath.win32.normalize(d);
  return d.replace(/[A-Z]/g, (c) => c.toLowerCase()).replace(/\\+$/, "");
}

type PermissionModeAgent =
  | "claude"
  | "codex"
  | "agy"
  | "pi"
  | "omp"
  | "opencode"
  | "gemini"
  | "grok"
  | "devin"
  | "amp";

export type ResumableAgent = "claude" | "codex" | "pi" | "omp" | "agy";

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

const FLAGS: Record<ResumableAgent, FlagTable> = {
  claude: {
    value: [
      "--model",
      "--permission-mode",
      "--settings",
      "--agent",
      "--agents",
      "--append-system-prompt",
      "--system-prompt",
      "--fallback-model",
      "--setting-sources",
      "--plugin-dir",
      "--output-format",
      "--input-format",
      "--max-turns",
      "--name",
    ],
    variadic: [
      "--add-dir",
      "--mcp-config",
      "--allowedTools",
      "--allowed-tools",
      "--disallowedTools",
      "--disallowed-tools",
      "--betas",
      "--tools",
    ],
    bool: [
      "--dangerously-skip-permissions",
      "--allow-dangerously-skip-permissions",
      "--verbose",
      "--ide",
      "--chrome",
      "--no-chrome",
      "--strict-mcp-config",
      "--debug",
    ],
    dropBool: ["-c", "--continue", "--fork-session", "-p", "--print"],
    dropValue: ["--session-id"],
  },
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
  pi: {
    value: [
      "--provider",
      "--model",
      "--api-key",
      "--system-prompt",
      "--append-system-prompt",
      "--thinking",
      "--session-dir",
      "--mode",
      "-n",
      "--name",
      "--tools",
      "--extension",
      "-e",
    ],
    variadic: ["--models"],
    bool: [
      "--no-tools",
      "--no-extensions",
      "--offline",
      "--verbose",
      "--approve",
      "-a",
      "--no-approve",
      "-na",
    ],
    dropBool: ["-c", "--continue", "--no-session"],
    dropValue: ["--session", "--session-id", "--fork"],
  },
  omp: {
    value: [
      "--model",
      "--smol",
      "--slow",
      "--plan",
      "--prewalk-into",
      "--plan-yolo-into",
      "--provider",
      "--api-key",
      "--system-prompt",
      "--system-prompt-template",
      "--append-system-prompt",
      "--profile",
      "--cwd",
      "--mode",
      "--config",
      "--add-dir",
      "--session-dir",
      "--models",
      "--tools",
      "--thinking",
      "--service-tier",
      "--hook",
      "-e",
      "--extension",
      "--skills",
      "--spinner-interval",
      "--max-fps",
      "--motion",
      "--max-time",
      "--warn-cost",
      "--max-cost",
      "--approval-mode",
    ],
    variadic: [],
    bool: [
      "--prewalk",
      "--no-prewalk",
      "--plan-yolo",
      "--allow-home",
      "--no-tools",
      "--no-judge",
      "--no-spotlight",
      "--offline",
      "--no-lsp",
      "--no-pty",
      "--hide-thinking",
      "--advisor",
      "--external-thinking",
      "--no-extensions",
      "--no-skills",
      "--no-rules",
      "--no-context-files",
      "--no-title",
      "--no-ui",
      "--auto-approve",
      "--yolo",
    ],
    // --goal starts a fresh session and refuses an explicit resume.
    dropBool: [
      "-c",
      "--continue",
      "--no-session",
      "-p",
      "--print",
      "--from-claude",
      "--from-codex",
    ],
    dropValue: ["--restore", "--goal", "--export", "--alias"],
  },
  agy: {
    value: [
      "--agent",
      "--effort",
      "--mode",
      "--model",
      "--project",
      "--settings",
      "--log-file",
      "--input-format",
      "--output-format",
      "--json-schema",
      "--print-timeout",
    ],
    variadic: ["--add-dir"],
    bool: [
      "--dangerously-skip-permissions",
      "--sandbox",
      "--remote-agent",
      "--remote-control",
      "--disable-slash-commands",
    ],
    // --new-project would make another project; -i's prompt is in the conversation already.
    dropBool: ["-c", "--continue", "-p", "--print", "--prompt", "--new-project"],
    dropValue: ["--conversation", "-i", "--prompt-interactive"],
  },
};

const EXTRA_FLAGS: Partial<Record<PermissionModeAgent, FlagTable>> = {
  opencode: {
    value: ["--server", "--log-level"],
    variadic: [],
    bool: ["--auto", "--standalone", "--print-logs"],
    dropBool: ["-c", "--continue"],
    dropValue: ["-s", "--session", "-p", "--prompt"],
  },
  grok: {
    value: [
      "-m",
      "--model",
      "--reasoning-effort",
      "--effort",
      "--permission-mode",
      "--sandbox",
      "--agent",
      "--agents",
      "--cwd",
      "--leader-socket",
      "--max-turns",
      "--output-format",
      "--system-prompt",
      "--system-prompt-file",
      "--system-prompt-override",
      "--rules",
      "--debug-file",
      "--json-schema",
    ],
    variadic: [
      "--add-dir",
      "--allow",
      "--allowedTools",
      "--allowed-tools",
      "--deny",
      "--disallowedTools",
      "--disallowed-tools",
      "--tools",
    ],
    bool: [
      "--always-approve",
      "--debug",
      "--disable-web-search",
      "--fullscreen",
      "--minimal",
      "--no-alt-screen",
      "--no-memory",
      "--no-plan",
      "--no-subagents",
      "--oauth",
      "--verbatim",
      "--restore-code",
    ],
    dropBool: ["-c", "--continue", "--fork-session"],
    dropValue: ["-s", "--session-id", "-p", "--single", "--prompt-file", "--prompt-json"],
  },
  devin: {
    value: [
      "--model",
      "--permission-mode",
      "--config",
      "--process-model",
      "--verbosity",
      "--respect-workspace-trust",
    ],
    variadic: [],
    bool: ["--sandbox", "--cloud"],
    dropBool: ["-c", "--continue"],
    dropValue: ["-p", "--print", "--prompt-file", "--export"],
  },
  amp: {
    value: [
      "--visibility",
      "--settings-file",
      "--log-level",
      "--log-file",
      "--mcp-config",
      "-m",
      "--mode",
      "--features",
      "--executor",
      "--runner-dir",
      "--project",
      "--orb-size",
      "-l",
      "--label",
    ],
    variadic: [],
    bool: [
      "--dangerously-allow-all",
      "--notifications",
      "--no-notifications",
      "--color",
      "--no-color",
      "--ide",
      "--no-ide",
      "--fast",
      "--remote-control-terminal",
      "--no-remote-control-terminal",
    ],
    dropBool: ["--last", "--pick"],
    dropValue: ["-x", "--execute", "--title"],
    dropSub: ["threads", "thread", "t", "last", "l"],
  },
  gemini: {
    value: ["-m", "--model", "--approval-mode", "-o", "--output-format"],
    variadic: [
      "--policy",
      "--admin-policy",
      "--allowed-mcp-server-names",
      "--allowed-tools",
      "-e",
      "--extensions",
      "--include-directories",
    ],
    bool: [
      "-y",
      "--yolo",
      "-s",
      "--sandbox",
      "--skip-trust",
      "-d",
      "--debug",
      "--screen-reader",
      "--raw-output",
      "--accept-raw-output-risk",
    ],
    dropBool: [],
    dropValue: ["-p", "--prompt", "-i", "--prompt-interactive", "--session-file", "--session-id"],
  },
};

const PROGRAM_NAMES: Partial<Record<PermissionModeAgent, string[]>> = {
  agy: ["agy", "antigravity", "antigravity-cli"],
};

function keptFlags(agent: PermissionModeAgent, argv: string[]): string[] {
  const t = (FLAGS as Partial<Record<PermissionModeAgent, FlagTable>>)[agent] ?? EXTRA_FLAGS[agent];
  if (!t) return [];
  // `node /path/to/pi …` as well as `claude …`: start after the agent itself.
  const names = PROGRAM_NAMES[agent] ?? [agent];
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

export function resumeArgs(agent: PermissionModeAgent, flags: string[], session: string): string[] {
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
  if (agent === "pi" || agent === "opencode") return [...flags, "--session", session];
  if (agent === "amp") return [...flags, "threads", "continue", session];
  // omp's --resume takes the session file as well as an id.
  if (agent === "omp") return [...flags, "--resume", session];
  return [...flags, "--resume", session];
}

const RE_CODEX_MEM_CITATION = /<oai-mem-citation>[\s\S]*?<\/oai-mem-citation>/g;

const RE_LEADING_TAG = /^\s*<([a-z][a-z0-9_-]*)[\s>]/;

export const RE_SYSTEM_REMINDER = /<system-reminder>[\s\S]*?<\/system-reminder>/g;

export function agyUserText(raw: string): string {
  const m = /<USER_REQUEST>\r?\n?([\s\S]*?)\r?\n?<\/USER_REQUEST>/.exec(raw);
  if (m) return m[1]!.trim();
  let t = raw.replace(/^\s*<USER_REQUEST>\r?\n?/, "");
  t = t.replace(/<(ADDITIONAL_METADATA|USER_SETTINGS_CHANGE)>[\s\S]*?(<\/\1>|$)/g, "");
  t = t.replace(/<\/USER_REQUEST>/g, "");
  return t.trim();
}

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
