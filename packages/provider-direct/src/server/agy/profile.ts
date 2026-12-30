// @effect-diagnostics nodeBuiltinImport:off -- Read local agy models, usage, skills, and saved conversations.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import type { ServerProvider, ServerProviderUsageLimits } from "@t3tools/contracts";
import {
  makeUnavailableUsageLimits,
  makeUsageLimits,
} from "@t3tools/provider-core/server/usageLimits";
import * as DateTime from "effect/DateTime";
import type { DirectEntry, DirectModel } from "../client.ts";
import { DirectError, fields, isDirectError, rows, string } from "../value.ts";

const execFile = NodeUtil.promisify(NodeChildProcess.execFile);

export interface AgyOptions {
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

export function resolveAgyBinary(options: AgyOptions): string {
  const isWin = options.platform === "win32";
  const configured = options.config.binaryPath?.trim() || options.env.AGY_BIN?.trim();
  const candidates = [
    ...(configured ? [configured] : []),
    NodePath.join(options.home, ".local", "bin", isWin ? "agy.exe" : "agy"),
  ];
  for (const candidate of candidates) {
    if (NodePath.isAbsolute(candidate) && isExecutable(candidate, isWin)) return candidate;
  }
  return configured || (isWin ? "agy.exe" : "agy");
}

export function parseAgyModels(output: string): DirectModel[] {
  const models: DirectModel[] = [];
  for (const line of output.split(/\r?\n/u)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const parts = trimmed.split(/\t|\s{2,}/u);
    if (parts.length < 2) continue;
    const [slug, ...rest] = parts;
    const id = slug?.trim();
    const label = rest.join(" ").trim();
    if (!id || !label || /\s/u.test(id)) continue;
    models.push({ id, label });
  }
  if (models.length > 0) {
    models[0] = { ...models[0]!, isDefault: true };
  }
  return models;
}

export function parseAgyUsage(raw: unknown, checkedAt: string): ServerProviderUsageLimits {
  const root = fields(raw);
  const command = fields(root.command);
  const data = fields(command.data);
  const groups = rows(data.groups);
  const windows: Array<{
    readonly id: string;
    readonly kind: "session" | "weekly" | "monthly" | "other";
    readonly label: string;
    readonly usedPercent: number;
    readonly resetsAt?: string;
  }> = [];
  for (const group of groups) {
    const groupName = string(group.name) ?? "Quota";
    for (const bucket of rows(group.buckets)) {
      const id = string(bucket.id);
      const remaining =
        typeof bucket.remaining_fraction === "number" ? bucket.remaining_fraction : undefined;
      if (!id || remaining === undefined) continue;
      const usedPercent = Math.max(0, Math.min(100, Math.round((1 - remaining) * 100)));
      const windowKind = string(bucket.window);
      const kind =
        windowKind === "5h"
          ? "session"
          : windowKind === "weekly"
            ? "weekly"
            : windowKind === "monthly"
              ? "monthly"
              : "other";
      const label = `${groupName} · ${windowKind === "5h" ? "5h" : windowKind === "weekly" ? "Weekly" : (string(bucket.name) ?? id)}`;
      const resetsAt = string(bucket.reset_time);
      windows.push({ id, kind, label, usedPercent, ...(resetsAt ? { resetsAt } : {}) });
    }
  }
  if (!windows.length) {
    return makeUnavailableUsageLimits({
      checkedAt,
      reason: "probeFailed",
      message: "No usage buckets returned.",
    });
  }
  return makeUsageLimits({ checkedAt, windows });
}

export function parseAgyConversations(output: string, cwd: string): DirectEntry[] {
  const entries: DirectEntry[] = [];
  for (const line of output.split(/\r?\n/u)) {
    const match =
      /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\s+\S+\s+\S+\s+(\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2})\s+\S+\s+(.+)$/iu.exec(
        line.trim(),
      );
    if (!match) continue;
    const [, id, dateStr, title] = match;
    if (!id || !title) continue;
    entries.push({
      sessionId: id,
      title: title.trim(),
      cwd,
      updatedAt: dateStr!.replace(" ", "T") + ":00",
    });
  }
  return entries;
}

export async function readAgySkills(home: string): Promise<ServerProvider["skills"]> {
  const roots = [
    NodePath.join(home, ".gemini", "config", "skills"),
    NodePath.join(home, ".gemini", "antigravity-cli", "skills"),
    NodePath.join(home, ".agents", "skills"),
  ];
  const seen = new Set<string>();
  const skills: Array<ServerProvider["skills"][number]> = [];
  for (const root of roots) {
    const entries = await NodeFSP.readdir(root, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (seen.has(entry.name) || (!entry.isDirectory() && !entry.isSymbolicLink())) continue;
      const skillFile = NodePath.join(root, entry.name, "SKILL.md");
      const text = await NodeFSP.readFile(skillFile, "utf8").catch(() => "");
      if (!text) continue;
      seen.add(entry.name);
      const descMatch = /^description:\s*["']?(.+?)["']?\s*$/mu.exec(text.slice(0, 2048));
      skills.push({
        name: `$${entry.name}`,
        ...(descMatch?.[1] ? { description: descMatch[1].trim() } : {}),
      } as ServerProvider["skills"][number]);
    }
  }
  return skills.toSorted((a, b) => a.name.localeCompare(b.name));
}

export async function runAgyCommand(
  binary: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  signal: AbortSignal,
  timeout = 30_000,
): Promise<string> {
  try {
    const { stdout } = await execFile(binary, args, {
      env,
      signal,
      timeout,
      maxBuffer: 4 * 1024 * 1024,
      windowsHide: true,
    });
    return stdout;
  } catch (cause) {
    const err = cause as {
      readonly killed?: boolean;
      readonly signal?: string | null;
      readonly code?: string | number | null;
      readonly name?: string;
    };
    if (
      err?.killed ||
      err?.signal === "SIGTERM" ||
      err?.code === "ETIMEDOUT" ||
      err?.name === "AbortError"
    ) {
      throw new DirectError({ reason: "timeout", cause });
    }
    if (err?.code === "ENOENT") {
      throw new DirectError({ reason: "offline", cause });
    }
    throw cause;
  }
}

export async function readAgyVersion(
  binary: string,
  env: NodeJS.ProcessEnv,
  signal: AbortSignal,
): Promise<string | undefined> {
  try {
    const stdout = await runAgyCommand(binary, ["--version"], env, signal, 5_000);
    const first = stdout
      .split(/\r?\n/u)
      .map((line) => line.trim())
      .find(Boolean);
    return first || undefined;
  } catch (cause) {
    if (isDirectError(cause) && cause.reason === "offline") throw cause;
    return undefined;
  }
}

export async function readAgyUsage(
  binary: string,
  env: NodeJS.ProcessEnv,
  signal: AbortSignal,
): Promise<ServerProviderUsageLimits> {
  const checkedAt = DateTime.formatIso(DateTime.nowUnsafe());
  const stdout = await runAgyCommand(binary, ["usage", "--json"], env, signal, 30_000);
  return parseAgyUsage(JSON.parse(stdout), checkedAt);
}
