// @effect-diagnostics nodeBuiltinImport:off -- Reads local WorkBuddy bundle metadata, models, skills, and session JSONL files.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import type { ServerProvider } from "@t3tools/contracts";
import type { DirectCatalog, DirectEntry, DirectModel, HistoricalLine } from "../client.ts";
import { fields, rows, string } from "../value.ts";

const execFile = NodeUtil.promisify(NodeChildProcess.execFile);

export interface WorkbuddyOptions {
  readonly home: string;
  readonly platform: NodeJS.Platform;
  readonly env: NodeJS.ProcessEnv;
  readonly config: { readonly binaryPath?: string | undefined };
}

function isFile(file: string): boolean {
  try {
    return NodeFS.statSync(file).isFile();
  } catch {
    return false;
  }
}

function isExecutable(file: string, isWin: boolean): boolean {
  try {
    NodeFS.accessSync(file, isWin ? NodeFS.constants.F_OK : NodeFS.constants.X_OK);
    return NodeFS.statSync(file).isFile();
  } catch {
    return false;
  }
}

function pickCliEntryFromDir(distDir: string): string | undefined {
  const preferred = ["codebuddy-lite-wb.mjs", "codebuddy.mjs", "codebuddy.js"];
  for (const name of preferred) {
    const candidate = NodePath.join(distDir, name);
    if (isFile(candidate)) return candidate;
  }
  try {
    const match = NodeFS.readdirSync(distDir)
      .filter((name) => /^codebuddy.*\.(?:mjs|cjs|js)$/iu.test(name))
      .toSorted()[0];
    return match ? NodePath.join(distDir, match) : undefined;
  } catch {
    return undefined;
  }
}

export function resolveWorkbuddyEntry(options: WorkbuddyOptions): string | undefined {
  const configured = options.config.binaryPath?.trim() || options.env.WORKBUDDY_BIN?.trim();
  if (configured && NodePath.isAbsolute(configured)) {
    if (configured.endsWith(".app")) {
      const dist = NodePath.join(
        configured,
        "Contents",
        "Resources",
        "app.asar.unpacked",
        "cli",
        "dist",
      );
      const found = pickCliEntryFromDir(dist);
      if (found) return found;
    } else if (isFile(configured)) {
      return configured;
    }
  }
  if (options.platform === "darwin") {
    const appRoots = [
      "/Applications/WorkBuddy.app",
      NodePath.join(options.home, "Applications", "WorkBuddy.app"),
    ];
    for (const root of appRoots) {
      const dist = NodePath.join(root, "Contents", "Resources", "app.asar.unpacked", "cli", "dist");
      const found = pickCliEntryFromDir(dist);
      if (found) return found;
    }
  }
  return undefined;
}

export function resolveWorkbuddyNode(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
): { readonly command: string; readonly electronAsNode: boolean } {
  const isWin = platform === "win32";
  const exe = isWin ? "node.exe" : "node";
  const candidates = [
    env.WORKBUDDY_NODE_BIN?.trim(),
    ...(isWin ? [] : ["/opt/homebrew/bin/node", "/usr/local/bin/node"]),
  ].filter((item): item is string => !!item && NodePath.isAbsolute(item));
  for (const candidate of candidates) {
    if (isExecutable(candidate, isWin)) return { command: candidate, electronAsNode: false };
  }
  const pathValue = env.PATH ?? "";
  for (const dir of pathValue.split(NodePath.delimiter)) {
    if (!dir) continue;
    const candidate = NodePath.join(dir, exe);
    if (isExecutable(candidate, isWin)) return { command: candidate, electronAsNode: false };
  }
  const electronAsNode = "electron" in process.versions;
  return { command: process.execPath, electronAsNode };
}

export function workbuddyConfigDir(options: WorkbuddyOptions): string {
  const custom =
    options.env.WORKBUDDY_CONFIG_DIR?.trim() || options.env.CODEBUDDY_CONFIG_DIR?.trim();
  if (custom && NodePath.isAbsolute(custom)) return custom;
  return NodePath.join(options.home, ".workbuddy");
}

export function workbuddyEnv(
  env: NodeJS.ProcessEnv,
  configDir: string,
  electronAsNode = false,
): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = { ...env };
  for (const key of Object.keys(out)) {
    const upper = key.toUpperCase();
    if (
      upper.startsWith("ANTIGRAVITY_") ||
      upper.startsWith("AGY_") ||
      upper.startsWith("T3CODE_") ||
      upper.startsWith("T3_") ||
      upper.startsWith("TIANSHU_")
    ) {
      delete out[key];
    }
  }
  // Ambient proxy variables can trigger an axios setProxy error inside WorkBuddy's bundled CLI.
  if (!out.WORKBUDDY_PROXY_SOURCE) {
    for (const key of Object.keys(out)) {
      if (/^(?:HTTP_PROXY|HTTPS_PROXY|ALL_PROXY)$/iu.test(key)) delete out[key];
    }
  }
  out.CODEBUDDY_CONFIG_DIR = configDir;
  out.WORKBUDDY_CONFIG_DIR = configDir;
  if (electronAsNode) {
    out.ELECTRON_RUN_AS_NODE = "1";
  } else {
    delete out.ELECTRON_RUN_AS_NODE;
  }
  return out;
}

function readJsonSync(file: string): unknown {
  try {
    return JSON.parse(NodeFS.readFileSync(file, "utf8")) as unknown;
  } catch {
    return undefined;
  }
}

function parseEffortList(raw: Record<string, unknown>): {
  efforts?: readonly string[];
  defaultEffort?: string;
} {
  const reasoning = fields(raw.reasoning);
  const supported = Array.isArray(reasoning.supportedEfforts)
    ? reasoning.supportedEfforts
        .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
        .map((item) => item.trim())
    : [];
  const defaultEffort = string(reasoning.defaultEffort) ?? string(reasoning.effort);
  if (supported.length > 0) {
    return {
      efforts: supported,
      ...(defaultEffort && supported.includes(defaultEffort)
        ? { defaultEffort }
        : { defaultEffort: supported[0]! }),
    };
  }
  if (raw.supportsReasoning === true) {
    return {
      efforts: ["low", "medium", "high"],
      ...(defaultEffort ? { defaultEffort } : { defaultEffort: "medium" }),
    };
  }
  return {};
}

function positiveInt(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? Math.floor(value)
    : undefined;
}

export function parseWorkbuddyModels(
  productJson: unknown,
  customModelsJson: unknown,
): readonly DirectModel[] {
  const seen = new Set<string>();
  const customModels: DirectModel[] = [];
  const officialModels: DirectModel[] = [];

  for (const raw of rows(customModelsJson)) {
    const rawId = string(raw.id);
    if (!rawId) continue;
    const id =
      rawId.startsWith("custom-local:") || rawId.startsWith("custom:")
        ? rawId
        : `custom-local:${rawId}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const label = string(raw.name) ?? string(raw.displayName) ?? rawId;
    const contextWindow = positiveInt(raw.contextWindow) ?? positiveInt(raw.maxInputTokens);
    const reasoning = parseEffortList(raw);
    customModels.push({
      id,
      label,
      ...(contextWindow ? { contextWindow } : {}),
      ...reasoning,
    });
  }

  const productModels = rows(fields(productJson).models);
  if (!seen.has("auto")) {
    seen.add("auto");
    officialModels.push({ id: "auto", label: "Auto" });
  }
  for (const raw of productModels) {
    const id = string(raw.id);
    if (!id || id === "default" || seen.has(id)) continue;
    seen.add(id);
    const label = string(raw.name) ?? string(raw.displayName) ?? id;
    const contextWindow = positiveInt(raw.contextWindow) ?? positiveInt(raw.maxInputTokens);
    const reasoning = parseEffortList(raw);
    officialModels.push({
      id,
      label,
      ...(contextWindow ? { contextWindow } : {}),
      ...reasoning,
    });
  }

  // Prefer standalone custom-local models first so fresh runs work without desktop auth handover.
  const combined = [...customModels, ...officialModels];
  if (combined.length > 0) {
    const first = combined[0]!;
    combined[0] = { ...first, isDefault: true };
  }
  return combined;
}

export async function readWorkbuddySkills(configDir: string): Promise<ServerProvider["skills"]> {
  const root = NodePath.join(configDir, "skills");
  const entries = await NodeFSP.readdir(root, { withFileTypes: true }).catch(() => []);
  const skills: Array<ServerProvider["skills"][number]> = [];
  for (const entry of entries) {
    if ((!entry.isDirectory() && !entry.isSymbolicLink()) || entry.name.startsWith(".")) continue;
    const skillFile = NodePath.join(root, entry.name, "SKILL.md");
    const text = await NodeFSP.readFile(skillFile, "utf8").catch(() => "");
    if (!text) continue;
    const descMatch = /^description:\s*["']?(.+?)["']?\s*$/mu.exec(text.slice(0, 2048));
    skills.push({
      name: `$${entry.name}`,
      ...(descMatch?.[1] ? { description: descMatch[1].trim() } : {}),
    } as ServerProvider["skills"][number]);
  }
  return skills.toSorted((a, b) => a.name.localeCompare(b.name));
}

export async function readWorkbuddyCatalog(
  options: WorkbuddyOptions,
  entry: string,
  configDir: string,
  signal: AbortSignal,
): Promise<DirectCatalog> {
  const cliRoot = NodePath.resolve(NodePath.dirname(entry), "..");
  const pkg = fields(readJsonSync(NodePath.join(cliRoot, "package.json")));
  let version = string(pkg.version);
  if (!version) {
    const node = resolveWorkbuddyNode(options.env, options.platform);
    try {
      const { stdout } = await execFile(node.command, [entry, "--version"], {
        env: workbuddyEnv(options.env, configDir, node.electronAsNode),
        signal,
        timeout: 8000,
        windowsHide: true,
      });
      version = string(stdout.trim().split(/\r?\n/u)[0]?.trim());
    } catch {
      version = undefined;
    }
  }
  const productJson = readJsonSync(NodePath.join(cliRoot, "product.json"));
  const customModelsJson = readJsonSync(NodePath.join(configDir, "models.json"));
  const models = parseWorkbuddyModels(productJson, customModelsJson);
  const skills = await readWorkbuddySkills(configDir);
  return {
    ...(version ? { version } : {}),
    models,
    skills,
    modes: [
      { id: "auto", label: "Auto", isDefault: true },
      { id: "acceptEdits", label: "Accept edits" },
      { id: "plan", label: "Plan" },
      { id: "default", label: "Ask before edits" },
    ],
  };
}

function extractMessageText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const chunks: string[] = [];
  for (const part of content) {
    if (typeof part === "string") {
      chunks.push(part);
      continue;
    }
    const obj = fields(part);
    const type = string(obj.type);
    if (type === "text" || type === "input_text" || type === "output_text") {
      const text = string(obj.text);
      if (text) chunks.push(text);
    }
  }
  return chunks.join("\n").trim();
}

function normalizePath(value: string): string {
  return value.replace(/[\\/]+$/u, "");
}

function matchesCwd(entryCwd: string | undefined, targetCwd: string): boolean {
  if (!entryCwd) return false;
  return normalizePath(entryCwd) === normalizePath(targetCwd);
}

export async function listWorkbuddySessions(
  configDir: string,
  cwd: string,
): Promise<readonly DirectEntry[]> {
  const projectsRoot = NodePath.join(configDir, "projects");
  const projectDirs = await NodeFSP.readdir(projectsRoot, { withFileTypes: true }).catch(() => []);
  const entries: DirectEntry[] = [];
  for (const dir of projectDirs) {
    if (!dir.isDirectory()) continue;
    const dirPath = NodePath.join(projectsRoot, dir.name);
    const files = await NodeFSP.readdir(dirPath, { withFileTypes: true }).catch(() => []);
    for (const file of files) {
      if (!file.isFile() || !file.name.endsWith(".jsonl")) continue;
      const fullPath = NodePath.join(dirPath, file.name);
      const stat = await NodeFSP.stat(fullPath).catch(() => null);
      if (!stat) continue;
      const head = await NodeFSP.open(fullPath, "r")
        .then(async (fh) => {
          try {
            const buf = Buffer.alloc(16384);
            const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
            return buf.subarray(0, bytesRead).toString("utf8");
          } finally {
            await fh.close();
          }
        })
        .catch(() => "");
      if (!head) continue;
      let sessionId: string | undefined;
      let sessionCwd: string | undefined;
      let title = "";
      let model: string | undefined;
      for (const line of head.split(/\r?\n/u)) {
        const trimmed = line.trim();
        if (!trimmed.startsWith("{")) continue;
        let parsed: Record<string, unknown>;
        try {
          parsed = fields(JSON.parse(trimmed));
        } catch {
          continue;
        }
        if (!sessionId) sessionId = string(parsed.sessionId);
        if (!sessionCwd) sessionCwd = string(parsed.cwd);
        if (!title && parsed.type === "message" && parsed.role === "user") {
          title = extractMessageText(parsed.content).slice(0, 120);
        }
        if (!model && parsed.type === "message" && parsed.role === "assistant") {
          model = string(fields(parsed.providerData).model) ?? string(parsed.model);
        }
        if (sessionId && sessionCwd && title && model) break;
      }
      if (!matchesCwd(sessionCwd, cwd)) continue;
      const resolvedId = sessionId ?? file.name.slice(0, -".jsonl".length);
      entries.push({
        sessionId: resolvedId,
        title: title || resolvedId,
        cwd: sessionCwd!,
        updatedAt: stat.mtime.toISOString(),
        ...(model ? { model } : {}),
      });
    }
  }
  return entries.toSorted((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""));
}

export async function readWorkbuddyHistory(
  configDir: string,
  sessionId: string,
  cwd: string,
): Promise<readonly HistoricalLine[]> {
  const projectsRoot = NodePath.join(configDir, "projects");
  const projectDirs = await NodeFSP.readdir(projectsRoot, { withFileTypes: true }).catch(() => []);
  let targetFile: string | undefined;
  for (const dir of projectDirs) {
    if (!dir.isDirectory()) continue;
    const candidate = NodePath.join(projectsRoot, dir.name, `${sessionId}.jsonl`);
    if (isFile(candidate)) {
      targetFile = candidate;
      break;
    }
  }
  if (!targetFile) return [];
  const raw = await NodeFSP.readFile(targetFile, "utf8").catch(() => "");
  if (!raw) return [];
  const lines: HistoricalLine[] = [];
  let index = 0;
  for (const row of raw.split(/\r?\n/u)) {
    const trimmed = row.trim();
    if (!trimmed.startsWith("{")) continue;
    let obj: Record<string, unknown>;
    try {
      obj = fields(JSON.parse(trimmed));
    } catch {
      continue;
    }
    const rowCwd = string(obj.cwd);
    if (index === 0 && rowCwd && !matchesCwd(rowCwd, cwd)) return [];
    const type = string(obj.type);
    const id = string(obj.id) ?? `${sessionId}:${index}`;
    const at = string(obj.timestamp);
    index += 1;
    if (type === "message") {
      const role = string(obj.role);
      if (role !== "user" && role !== "assistant") continue;
      const text = extractMessageText(obj.content);
      if (!text) continue;
      lines.push({ id, role, text, ...(at ? { at } : {}) });
    } else if (type === "reasoning") {
      const text = extractMessageText(obj.content) || extractMessageText(obj.rawContent);
      if (!text) continue;
      lines.push({ id, role: "reasoning", text, ...(at ? { at } : {}) });
    }
  }
  return lines;
}
