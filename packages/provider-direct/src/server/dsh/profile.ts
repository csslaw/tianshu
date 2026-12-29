// @effect-diagnostics nodeBuiltinImport:off -- Read pre-migration IDs and profile metadata from the local DSH installation.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import type { DirectCatalog, DirectModel } from "../client.ts";
import { fields, rows, string, DirectError, isDirectError, type Fields } from "../value.ts";
import { previousState, type DshOptions } from "./host.ts";
import type { Connection } from "./link.ts";

export async function oldFile(options: DshOptions, name: "sessions" | "catalog" | "defaults") {
  const text = await NodeFSP.readFile(
    NodePath.join(previousState(options), name + ".json"),
    "utf8",
  ).catch(() => "");
  if (!text) return {};
  try {
    return fields(JSON.parse(text));
  } catch {
    return {};
  }
}
export async function lookup(options: DshOptions, id: string) {
  const saved = await oldFile(options, "sessions");
  const previous = fields(
    saved[id] ?? Object.values(saved).find((value) => fields(value).dsh === id),
  );
  const sessionId = string(previous.dsh) ?? id;
  if (!/^session-[\w-]{1,256}$/u.test(sessionId)) throw new DirectError({ reason: "missing" });
  return { sessionId, previous };
}

export async function profileSkills(roots: string[]) {
  const entries = new Map<
    string,
    { name: string; enabled: boolean; description: string; path: string }
  >();
  for (const root of roots) {
    const names = (await NodeFSP.readdir(root).catch(() => []))
      .filter((name) => !name.startsWith(".") && !entries.has(name))
      .sort();
    const skills = await Promise.all(
      names.map(async (name) => {
        const path = NodePath.join(root, name, "SKILL.md");
        const data = await NodeFSP.readFile(path, "utf8").catch(() => "");
        if (!data) return;
        const head =
          /^\ufeff?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/u.exec(
            data.slice(0, 16384),
          )?.[1] ?? "";
        const raw = /^description:[ \t]*([^\n]*(?:\n[ \t]+[^\n]*)*)/mu.exec(head)?.[1] ?? "";
        const description = raw
          .replace(/^[>|][-+]?/u, "")
          .trim()
          .replace(/^(['"])(.*)\1$/u, "$2")
          .replace(/\s+/gu, " ")
          .slice(0, 300);
        return {
          name,
          path,
          description: description || name,
          enabled: !/^user-invocable:\s*['"]?false['"]?\s*$/mu.test(head),
        };
      }),
    );
    for (const entry of skills) if (entry) entries.set(entry.name, entry);
  }
  return [...entries.values()].filter((s) => s.enabled);
}

export function dshSkills({ env, home }: DshOptions) {
  return profileSkills([
    NodePath.join(env.DSH_HOME ?? NodePath.join(home, ".dsh"), "skills"),
    NodePath.join(home, ".agents", "skills"),
  ]);
}

export interface Route extends DirectModel {
  provider: string;
  model: string;
}
function parseModels(data: Fields) {
  const preference = fields(data.default);
  const result: Route[] = [];
  for (const group of rows(data.groups)) {
    const provider = string(group.id);
    if (!provider) continue;
    for (const m of rows(group.models)) {
      const model = string(m.id);
      if (!model) continue;
      const r = fields(m.reasoning);
      const efforts = rows(r.efforts).flatMap((e) => string(e.id) ?? []);
      const isDefault = preference.provider === provider && preference.model === model;
      const level =
        (isDefault ? string(preference.reasoningEffort) : undefined) ?? string(r.defaultEffort);
      result.push({
        id: provider + "/" + model,
        provider,
        model,
        label: string(m.name) ?? model,
        isDefault,
        efforts,
        ...(level && efforts.includes(level) ? { defaultEffort: level } : {}),
        ...(typeof m.contextWindow === "number" ? { contextWindow: m.contextWindow } : {}),
      });
    }
  }
  const labels = new Set(
    result
      .filter((m, i) => result.findIndex((other) => other.label === m.label) !== i)
      .map((m) => m.label),
  );
  return result.map((m) =>
    labels.has(m.label) ? { ...m, label: m.label + " · " + m.provider } : m,
  );
}
export async function catalog(link: Connection, options: DshOptions, signal: AbortSignal) {
  const result = await link.call("models/catalog", {}, signal).catch(async (error: unknown) => {
    if (!isDirectError(error) || error.reason !== "request") throw error;
    return link.call("session/modelCatalog", {}, signal);
  });
  const presets = await link.call("agentPresets/list", {}, signal);
  const defaults = await oldFile(options, "defaults");
  const items = rows(presets.presets).filter(
    (m) => !m.broken && string(m.id) && !String(m.id).includes("-child-"),
  );
  const selected = items.find((m) => m.id === defaults.preset) ?? items.find((m) => m.isDefault);
  return {
    models: parseModels(result),
    modes: items.map((m) => ({
      id: String(m.id),
      label: string(m.name) ?? String(m.id),
      isDefault: m === selected,
    })),
  } satisfies DirectCatalog;
}
