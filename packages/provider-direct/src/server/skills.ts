// @effect-diagnostics nodeBuiltinImport:off -- Reads local SKILL.md metadata from provider skill directories.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import type { ServerProvider } from "@t3tools/contracts";

function extractSkillDescription(text: string): string | undefined {
  const head =
    /^\ufeff?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/u.exec(text.slice(0, 16384))?.[1] ??
    text.slice(0, 2048);
  const raw = /^description:[ \t]*([^\n]*(?:\n[ \t]+[^\n]*)*)/mu.exec(head)?.[1] ?? "";
  const description = raw
    .replace(/^[>|][-+]?/u, "")
    .trim()
    .replace(/^(['"])([\s\S]*)\1$/u, "$2")
    .replace(/\s+/gu, " ")
    .trim()
    .slice(0, 300);
  return description.length > 0 ? description : undefined;
}

export async function readLocalSkillDirectories(
  roots: ReadonlyArray<string>,
): Promise<ServerProvider["skills"]> {
  const seen = new Set<string>();
  const skills: Array<ServerProvider["skills"][number]> = [];
  for (const root of roots) {
    const entries = await NodeFSP.readdir(root, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (entry.name.startsWith(".") || (!entry.isDirectory() && !entry.isSymbolicLink())) {
        continue;
      }
      const name = entry.name.trim();
      if (!name || seen.has(name)) continue;
      const skillFile = NodePath.join(root, entry.name, "SKILL.md");
      const text = await NodeFSP.readFile(skillFile, "utf8").catch(() => "");
      if (!text) continue;
      seen.add(name);
      const description = extractSkillDescription(text);
      skills.push({
        name,
        path: skillFile,
        enabled: true,
        ...(description ? { description } : {}),
      });
    }
  }
  return skills.toSorted((a, b) => a.name.localeCompare(b.name));
}
