// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import type { HerdrAgent, HerdrSlashCommand } from "@t3tools/contracts";

const MAX_HEAD = 8 * 1024;
const MAX_COMMANDS = 100;
const TTL_MS = 60 * 1000;
const NAME_RE = /^[\w:.-]{1,80}$/;

const BUILTIN_COMMANDS: Record<HerdrAgent, readonly HerdrSlashCommand[]> = {
  claude: [
    { name: "model", description: "Switch model", source: "builtin" },
    { name: "compact", description: "Compact conversation context", source: "builtin" },
    { name: "clear", description: "Clear conversation history", source: "builtin" },
    { name: "status", description: "Show session status", source: "builtin" },
    { name: "cost", description: "Show token usage and cost", source: "builtin" },
    { name: "plan", description: "Toggle plan mode", source: "builtin" },
    { name: "review", description: "Review changes", source: "builtin" },
    { name: "help", description: "Show help", source: "builtin" },
  ],
  codex: [
    { name: "model", description: "Switch model", source: "builtin" },
    { name: "compact", description: "Compact conversation context", source: "builtin" },
    { name: "new", description: "Start a new session", source: "builtin" },
    { name: "status", description: "Show session status", source: "builtin" },
    { name: "review", description: "Review working tree changes", source: "builtin" },
    { name: "diff", description: "Show git diff", source: "builtin" },
    { name: "approvals", description: "Change approval mode", source: "builtin" },
    { name: "help", description: "Show help", source: "builtin" },
  ],
  agy: [
    { name: "model", description: "Switch model", source: "builtin" },
    { name: "new", description: "Start a new conversation", source: "builtin" },
    { name: "compact", description: "Compact conversation context", source: "builtin" },
    { name: "status", description: "Show session status", source: "builtin" },
    { name: "help", description: "Show help", source: "builtin" },
  ],
  grok: [
    { name: "model", description: "Switch model", source: "builtin" },
    { name: "compact", description: "Compact conversation context", source: "builtin" },
    { name: "clear", description: "Clear conversation history", source: "builtin" },
    { name: "status", description: "Show session status", source: "builtin" },
    { name: "usage", description: "Show usage summary", source: "builtin" },
    { name: "help", description: "Show help", source: "builtin" },
  ],
  opencode: [
    { name: "models", description: "List or switch models", source: "builtin" },
    { name: "compact", description: "Compact conversation context", source: "builtin" },
    { name: "new", description: "Start a new session", source: "builtin" },
    { name: "status", description: "Show session status", source: "builtin" },
    { name: "sessions", description: "List saved sessions", source: "builtin" },
    { name: "help", description: "Show help", source: "builtin" },
  ],
  pi: [
    { name: "model", description: "Switch model", source: "builtin" },
    { name: "compact", description: "Compact conversation context", source: "builtin" },
    { name: "new", description: "Start a new session", source: "builtin" },
    { name: "tree", description: "Browse session tree", source: "builtin" },
    { name: "help", description: "Show help", source: "builtin" },
  ],
  omp: [
    { name: "model", description: "Switch model", source: "builtin" },
    { name: "compact", description: "Compact conversation context", source: "builtin" },
    { name: "new", description: "Start a new session", source: "builtin" },
    { name: "tree", description: "Browse session tree", source: "builtin" },
    { name: "help", description: "Show help", source: "builtin" },
  ],
  amp: [{ name: "help", description: "Show help", source: "builtin" }],
  devin: [{ name: "help", description: "Show help", source: "builtin" }],
  hermes: [{ name: "help", description: "Show help", source: "builtin" }],
};

function readHead(file: string): string {
  let fd: number | null = null;
  try {
    fd = NodeFS.openSync(file, "r");
    const buffer = Buffer.alloc(MAX_HEAD);
    const read = NodeFS.readSync(fd, buffer, 0, MAX_HEAD, 0);
    return buffer.subarray(0, read).toString("utf8");
  } catch {
    return "";
  } finally {
    if (fd !== null) NodeFS.closeSync(fd);
  }
}

function unquote(value: string): string {
  return value.trim().replace(/^(['"])(.*)\1$/, "$2");
}

export function describeSlashFile(text: string): {
  name?: string | undefined;
  description: string;
  hint?: string | undefined;
} {
  let body = text;
  const fields: Record<string, string> = {};
  const fm = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
  if (fm?.[1]) {
    body = text.slice(fm[0].length);
    for (const line of fm[1].split(/\r?\n/)) {
      const m = /^([A-Za-z][\w-]*):\s*(.*)$/.exec(line);
      if (m?.[1] && m[2] && !/^[|>]/.test(m[2])) {
        fields[m[1].toLowerCase()] = unquote(m[2]);
      }
    }
  }
  const first = body
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line && !line.startsWith("#") && !line.startsWith("<!--"));
  return {
    name: fields.name,
    description: (fields.description ?? first ?? "").slice(0, 200),
    ...(fields["argument-hint"] ? { hint: fields["argument-hint"].slice(0, 80) } : {}),
  };
}

function scanMarkdownCommands(
  dir: string,
  prefix = "",
  depth = 0,
): Array<{ name: string; file: string }> {
  if (depth > 2) return [];
  let entries: NodeFS.Dirent[];
  try {
    entries = NodeFS.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const out: Array<{ name: string; file: string }> = [];
  for (const entry of entries) {
    if (entry.name.startsWith(".")) continue;
    const full = NodePath.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...scanMarkdownCommands(full, `${prefix}${entry.name}:`, depth + 1));
    } else if (entry.name.toLowerCase().endsWith(".md")) {
      out.push({ name: prefix + entry.name.slice(0, -3), file: full });
    }
  }
  return out;
}

function scanSkills(dir: string): Array<{ name: string; file: string }> {
  let entries: NodeFS.Dirent[];
  try {
    entries = NodeFS.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const out: Array<{ name: string; file: string }> = [];
  for (const entry of entries) {
    if (entry.name.startsWith(".")) continue;
    const skillFile = NodePath.join(dir, entry.name, "SKILL.md");
    try {
      if (NodeFS.statSync(skillFile).isFile()) {
        out.push({ name: entry.name, file: skillFile });
      }
    } catch {
      // Skip folders without SKILL.md.
    }
  }
  return out;
}

const commandCache = new Map<string, { at: number; commands: readonly HerdrSlashCommand[] }>();

export function listHerdrCommands(input: {
  readonly agent: HerdrAgent;
  readonly sessionHome?: string | undefined;
  readonly cwd: string;
  readonly home?: string | undefined;
  readonly now: number;
}): readonly HerdrSlashCommand[] {
  const now = input.now;
  const key = `${input.agent}:${input.sessionHome ?? ""}:${input.cwd}`;
  const cached = commandCache.get(key);
  if (cached && now - cached.at < TTL_MS) return cached.commands;

  const out: HerdrSlashCommand[] = [...BUILTIN_COMMANDS[input.agent]];
  const seen = new Set(out.map((c) => c.name));
  const add = (cmd: HerdrSlashCommand) => {
    if (out.length >= MAX_COMMANDS || !NAME_RE.test(cmd.name) || seen.has(cmd.name)) return;
    seen.add(cmd.name);
    out.push(cmd);
  };

  const userHome = input.home ?? NodeOS.homedir();
  const commandDirs = [
    ...(input.sessionHome ? [NodePath.join(input.sessionHome, "commands")] : []),
    NodePath.join(input.cwd, ".claude", "commands"),
  ];
  for (const dir of commandDirs) {
    for (const entry of scanMarkdownCommands(dir)) {
      const meta = describeSlashFile(readHead(entry.file));
      add({
        name: entry.name,
        description: meta.description || "Custom command",
        ...(meta.hint ? { hint: meta.hint } : {}),
        source: "command",
      });
    }
  }

  const skillDirs = [
    ...(input.sessionHome ? [NodePath.join(input.sessionHome, "skills")] : []),
    NodePath.join(userHome, ".agents", "skills"),
    NodePath.join(input.cwd, ".claude", "skills"),
  ];
  for (const dir of skillDirs) {
    for (const entry of scanSkills(dir)) {
      const meta = describeSlashFile(readHead(entry.file));
      add({
        name: meta.name && NAME_RE.test(meta.name) ? meta.name : entry.name,
        description: meta.description || "Skill",
        ...(meta.hint ? { hint: meta.hint } : {}),
        source: "skill",
      });
    }
  }

  commandCache.set(key, { at: now, commands: out });
  if (commandCache.size > 64) {
    commandCache.delete(commandCache.keys().next().value!);
  }
  return out;
}
