// @effect-diagnostics nodeBuiltinImport:off -- Read local mcode config and skills from the user's home directory.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import type { ServerProvider } from "@t3tools/contracts";
import type { DirectModel } from "../client.ts";
import { string } from "../value.ts";

const execFile = NodeUtil.promisify(NodeChildProcess.execFile);

export interface McodeOptions {
  readonly home: string;
  readonly platform: NodeJS.Platform;
  readonly env: NodeJS.ProcessEnv;
  readonly config: { readonly binaryPath?: string | undefined };
}

function isExecutable(file: string, isWin: boolean) {
  try {
    NodeFS.accessSync(file, isWin ? NodeFS.constants.F_OK : NodeFS.constants.X_OK);
    return NodeFS.statSync(file).isFile();
  } catch {
    return false;
  }
}

export function resolveMcodeBinary(options: McodeOptions): string {
  const isWin = options.platform === "win32";
  const configured = options.config.binaryPath?.trim() || options.env.MCODE_BIN?.trim();
  const candidates = [
    ...(configured ? [configured] : []),
    NodePath.join(options.home, ".minimax-code", "bin", isWin ? "mcode.exe" : "mcode"),
  ];
  for (const candidate of candidates) {
    if (NodePath.isAbsolute(candidate) && isExecutable(candidate, isWin)) return candidate;
  }
  return configured || (isWin ? "mcode.exe" : "mcode");
}

export function mcodeConfigDir(options: McodeOptions): string {
  const custom = options.env.MCODE_HOME?.trim();
  if (custom && NodePath.isAbsolute(custom)) return custom;
  return NodePath.join(options.home, ".minimax");
}

export function mcodeEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return {
    ...env,
    MCODE_DISABLE_TELEMETRY: env.MCODE_DISABLE_TELEMETRY ?? "1",
    DO_NOT_TRACK: env.DO_NOT_TRACK ?? "1",
  };
}

/**
 * Lightweight parser for ~/.minimax/config.yaml extracting `defaultModel` and
 * `provider.<providerId>.models.<modelId>` metadata without pulling a YAML dependency.
 */
export function parseMcodeConfig(yamlText: string): {
  defaultModel?: string;
  models: DirectModel[];
} {
  const lines = yamlText.split(/\r?\n/u);
  let defaultModel: string | undefined;
  let inProvider = false;
  let providerIndent = -1;
  let currentProvider: string | undefined;
  let providerSubIndent = -1;
  let inModels = false;
  let modelsIndent = -1;
  let currentModelId: string | undefined;
  let modelIndent = -1;
  let inLimit = false;
  let limitIndent = -1;
  let inVariants = false;
  let variantsIndent = -1;

  interface DraftModel {
    id: string;
    label: string;
    contextWindow?: number;
    efforts: string[];
  }
  const drafts = new Map<string, DraftModel>();
  const getDraft = (providerId: string, modelId: string): DraftModel => {
    const slug = `${providerId}/${modelId}`;
    let existing = drafts.get(slug);
    if (!existing) {
      existing = { id: slug, label: modelId, efforts: [] };
      drafts.set(slug, existing);
    }
    return existing;
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const indent = rawLine.length - rawLine.trimStart().length;

    if (indent === 0) {
      const defMatch = /^defaultModel:\s*["']?([^"'\s#]+)["']?\s*$/u.exec(trimmed);
      if (defMatch?.[1]) {
        defaultModel = defMatch[1];
      }
      inProvider = trimmed === "provider:";
      providerIndent = inProvider ? indent : -1;
      currentProvider = undefined;
      inModels = false;
      currentModelId = undefined;
      inLimit = false;
      inVariants = false;
      continue;
    }

    if (!inProvider) continue;

    if (indent <= providerIndent) {
      inProvider = false;
      continue;
    }

    const keyMatch = /^["']?([^"':]+)["']?:\s*(.*)$/u.exec(trimmed);
    if (!keyMatch) continue;
    const key = keyMatch[1]!.trim();
    const rest = keyMatch[2]!.trim();

    if (providerSubIndent === -1 || indent === providerSubIndent) {
      providerSubIndent = indent;
      currentProvider = key;
      inModels = false;
      modelsIndent = -1;
      currentModelId = undefined;
      modelIndent = -1;
      inLimit = false;
      inVariants = false;
      continue;
    }

    if (!currentProvider) continue;

    if (indent < providerSubIndent) continue;

    if (!inModels || indent <= modelsIndent) {
      if (key === "models" && rest === "") {
        inModels = true;
        modelsIndent = indent;
        currentModelId = undefined;
        modelIndent = -1;
        inLimit = false;
        inVariants = false;
      } else if (indent === modelsIndent) {
        inModels = false;
      }
      continue;
    }

    if (modelIndent === -1 || indent === modelIndent) {
      modelIndent = indent;
      currentModelId = key;
      getDraft(currentProvider, currentModelId);
      inLimit = false;
      limitIndent = -1;
      inVariants = false;
      variantsIndent = -1;
      continue;
    }

    if (!currentModelId) continue;
    const draft = getDraft(currentProvider, currentModelId);

    if (inLimit && indent > limitIndent) {
      if (key === "context") {
        const parsed = Number(rest);
        if (Number.isFinite(parsed) && parsed > 0) draft.contextWindow = parsed;
      }
      continue;
    }
    inLimit = false;

    if (inVariants && indent > variantsIndent) {
      if (indent === variantsIndent + 2 && !draft.efforts.includes(key)) {
        draft.efforts.push(key);
      }
      continue;
    }
    inVariants = false;

    if (indent === modelIndent + 2) {
      if (key === "name" && rest) {
        draft.label = rest.replace(/^["']|["']$/gu, "");
      } else if (key === "limit") {
        inLimit = true;
        limitIndent = indent;
      } else if (key === "variants") {
        inVariants = true;
        variantsIndent = indent;
      }
    }
  }

  const models: DirectModel[] = [...drafts.values()].map((item) => ({
    id: item.id,
    label: item.label,
    ...(item.id === defaultModel ? { isDefault: true } : {}),
    ...(item.contextWindow ? { contextWindow: item.contextWindow } : {}),
    ...(item.efforts.length ? { efforts: item.efforts, defaultEffort: item.efforts[0] } : {}),
  }));
  if (defaultModel && !models.some((m) => m.id === defaultModel)) {
    models.unshift({ id: defaultModel, label: defaultModel, isDefault: true });
  }
  return { ...(defaultModel ? { defaultModel } : {}), models };
}

export async function readMcodeSkills(configDir: string): Promise<ServerProvider["skills"]> {
  const root = NodePath.join(configDir, "skills");
  const entries = await NodeFSP.readdir(root, { withFileTypes: true }).catch(() => []);
  const skills: Array<ServerProvider["skills"][number]> = [];
  for (const entry of entries) {
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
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

export async function readMcodeVersion(
  binary: string,
  env: NodeJS.ProcessEnv,
  signal: AbortSignal,
): Promise<string | undefined> {
  try {
    const { stdout } = await execFile(binary, ["--version"], {
      env: mcodeEnv(env),
      signal,
      timeout: 5000,
      windowsHide: true,
    });
    const text = stdout.trim().split(/\r?\n/u)[0]?.trim();
    return string(text) ?? undefined;
  } catch {
    return undefined;
  }
}

export async function listMcodeSessions(configDir: string, cwd: string) {
  const root = NodePath.join(configDir, "sessions");
  const entries = await NodeFSP.readdir(root, { withFileTypes: true }).catch(() => []);
  const sessions: Array<{
    sessionId: string;
    title: string;
    cwd: string;
    updatedAt?: string;
  }> = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !entry.name.startsWith("mvs_")) continue;
    const stat = await NodeFSP.stat(NodePath.join(root, entry.name)).catch(() => null);
    if (!stat) continue;
    sessions.push({
      sessionId: entry.name,
      title: entry.name,
      cwd,
      updatedAt: stat.mtime.toISOString(),
    });
  }
  return sessions.toSorted((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""));
}
