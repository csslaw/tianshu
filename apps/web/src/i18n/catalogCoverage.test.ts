// @effect-diagnostics nodeBuiltinImport:off - A static scan of the source tree needs synchronous Node file APIs.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { expect, it } from "vite-plus/test";

import { zhCN } from "./catalog";

const SRC = NodePath.resolve(import.meta.dirname, "..");
const LITERAL = String.raw`(?:"((?:[^"\\\n]|\\.)*)"|'((?:[^'\\\n]|\\.)*)'|\x60([^\x60$\\]*)\x60)`;

function* sourceFiles(dir: string): Generator<string> {
  for (const entry of NodeFS.readdirSync(dir, { withFileTypes: true })) {
    const full = NodePath.join(dir, entry.name);
    if (entry.isDirectory()) yield* sourceFiles(full);
    else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) yield full;
  }
}

// A literal handed to uiText() or to a useUiText() result that catalog.ts lacks renders English in the
// Chinese UI, and the catalog test below it cannot see it because it only walks keys the catalog has.
it("has a catalog entry for every literal passed to uiText or a useUiText result", () => {
  const missing: string[] = [];
  for (const file of sourceFiles(SRC)) {
    const source = NodeFS.readFileSync(file, "utf8");
    const names = new Set(["uiText"]);
    for (const match of source.matchAll(/const\s+(\w+)\s*=\s*useUiText\(\)/g)) names.add(match[1]!);
    for (const name of names) {
      const call = new RegExp(String.raw`(?<![\w.])${name}\(\s*${LITERAL}`, "g");
      for (const match of source.matchAll(call)) {
        const text = (match[1] ?? match[2] ?? match[3] ?? "")
          .replace(/\\(["'])/g, "$1")
          .replace(/\\n/g, "\n");
        if (!/[A-Za-z]/.test(text) || /[一-鿿]/.test(text) || Object.hasOwn(zhCN, text)) {
          continue;
        }
        const line = source.slice(0, match.index).split("\n").length;
        missing.push(`${NodePath.relative(SRC, file)}:${line} ${JSON.stringify(text)}`);
      }
    }
  }
  expect(missing).toEqual([]);
});
