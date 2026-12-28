import { parseSync } from "vite-plus";
import { format } from "vite-plus/fmt";

import { defineUpstreamSource } from "./lib/upstream-source.ts";

const folder = "apps/web/src/dailyNotes/lody";

const lodyUrl = "https://github.com/LodyAI/Lody.git";
const today = "packages/components/src/components/today";
const sources = {
  "caret-geometry.ts": `${today}/editor/caret-geometry.ts`,
  "mention-keys.ts": `${today}/editor/mention-keys.ts`,
  "outline-keys.ts": `${today}/editor/outline-keys.ts`,
  "today-dnd.ts": `${today}/today-dnd.ts`,
  "today-dnd.test.ts": "packages/components/tests/today-dnd.test.ts",
  LICENSE: "LICENSE",
};

const imports = new Map([
  ["@/lib/ime", "../editor/ime"],
  ["./outline-keys", "./outline-keys"],
  ["vitest", "vite-plus/test"],
  ["../src/components/today/today-dnd", "./today-dnd"],
]);

async function importSource(name: string, source: string, text: string) {
  const parsed = parseSync(name, text);
  const { staticImports, staticExports, dynamicImports } = parsed.module;
  if (
    parsed.errors.length ||
    dynamicImports.length ||
    staticExports.some((e) => e.entries.some((x) => x.moduleRequest))
  ) {
    throw new Error(`Review syntax and dependencies in ${source}.`);
  }
  const edits = staticImports.map(({ moduleRequest: { start, end, value } }) => {
    const target = imports.get(value);
    if (!target) throw new Error(`Unexpected import from ${value} in ${source}`);
    return { start, end, replacement: JSON.stringify(target) };
  });
  for (const { start, end } of staticExports) {
    if (/^export function (modelText|resolveShiftVertical)\(/.test(text.slice(start, end))) {
      edits.push({ start, end: start + "export ".length, replacement: "" });
    }
  }
  for (const { start, end, value } of parsed.comments) {
    if (
      /^\*\s+\* (Keys around a mention|Where a dragged node lands)/.test(value) &&
      value.includes("specs/today-outline.md") &&
      !/license|copyright|notice/i.test(value)
    ) {
      edits.push({ start, end, replacement: "/** See specs/today-outline.md in Lody. */" });
    }
  }
  for (const { start, end, replacement } of edits.sort((a, b) => b.start - a.start)) {
    text = text.slice(0, start) + replacement + text.slice(end);
  }
  const { code, errors } = await format(
    name,
    `// Adapted from LodyAI/Lody (Apache-2.0): ${source}
// Tianshu adjusts imports, exports, comments and formatting.
${text}`,
  );
  if (errors.length) throw new Error(`Could not format ${source}`);
  return code;
}

const lody = defineUpstreamSource({
  name: "Lody",
  folder,
  url: lodyUrl,
  sources,
  adapt: (name, source, read) => importSource(name, source, read(source)),
});

export const fetchLody = lody.fetch;
export const syncLody = lody.sync;

if (import.meta.main) await lody.run();
