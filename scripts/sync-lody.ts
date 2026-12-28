// @effect-diagnostics nodeBuiltinImport:off
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";
import * as NodeUtil from "node:util";
import { parseSync } from "vite-plus";
import { format } from "vite-plus/fmt";

const folder = "apps/web/src/dailyNotes/lody";
const lockName = "lody.lock.json";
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

function cachePath(root: string) {
  const common = NodeChildProcess.execFileSync(
    "git",
    ["rev-parse", "--path-format=absolute", "--git-common-dir"],
    {
      cwd: root,
      encoding: "utf8",
    },
  ).trim();
  return NodePath.join(common, "tianshu-upstreams", "lody.git");
}

export function fetchLody(root: string) {
  const repo = cachePath(root);
  if (!NodeFS.existsSync(repo)) {
    NodeChildProcess.execFileSync("git", [
      "clone",
      "--quiet",
      "--bare",
      "--filter=blob:none",
      "--single-branch",
      "--no-tags",
      "--branch",
      "main",
      lodyUrl,
      repo,
    ]);
  } else {
    const url = NodeChildProcess.execFileSync("git", ["remote", "get-url", "origin"], {
      cwd: repo,
      encoding: "utf8",
    });
    if (url.trim() !== lodyUrl) throw new Error("Review the cached Lody origin before fetching.");
    NodeChildProcess.execFileSync(
      "git",
      [
        "fetch",
        "--quiet",
        "--no-tags",
        "--no-recurse-submodules",
        "origin",
        "refs/heads/main:refs/heads/main",
      ],
      { cwd: repo },
    );
  }
  return repo;
}

async function importSource(name: string, source: string, text: string) {
  if (name === "LICENSE") return text;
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

type Files = Record<string, string>;

function lockText(commit: string, files: Files) {
  const hashes = Object.entries(files).map(([name, text]) => [
    name,
    NodeCrypto.createHash("sha256").update(text).digest("hex"),
  ]);
  return JSON.stringify({ commit, files: Object.fromEntries(hashes) }, null, 2) + "\n";
}

function readLocal(root: string) {
  const read = (name: string) => {
    const path = NodePath.join(root, folder, name);
    if (!NodeFS.lstatSync(path).isFile()) throw new Error(`Expected a regular file: ${name}`);
    return NodeFS.readFileSync(path, "utf8").replaceAll("\r\n", "\n");
  };
  const files = Object.fromEntries(Object.keys(sources).map((name) => [name, read(name)]));
  const lock = read(lockName);
  const { commit } = JSON.parse(lock);
  if (
    typeof commit !== "string" ||
    !/^[a-f0-9]{40}$/.test(commit) ||
    lockText(commit, files) !== lock
  ) {
    throw new Error(
      "Local Lody sources differ from the lock. Move custom behavior into the caller before updating.",
    );
  }
  return { commit, files, lock };
}

function diff(before: Files, after: Files) {
  const cwd = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "tianshu-lody-"));
  try {
    for (const [dir, files] of [
      ["old", before],
      ["new", after],
    ] as const) {
      NodeFS.mkdirSync(NodePath.join(cwd, dir));
      for (const [file, text] of Object.entries(files))
        NodeFS.writeFileSync(NodePath.join(cwd, dir, file), text);
    }
    const result = NodeChildProcess.spawnSync(
      "git",
      [
        "diff",
        "--no-index",
        "--no-ext-diff",
        "--no-textconv",
        "--no-color",
        "--no-prefix",
        "old",
        "new",
      ],
      { cwd, encoding: "utf8" },
    );
    if (result.status !== 1 || !result.stdout)
      throw result.error ?? new Error(result.stderr || "Missing Lody diff");
    return result.stdout;
  } finally {
    NodeFS.rmSync(cwd, { recursive: true, force: true });
  }
}

export async function syncLody(root: string, repo?: string, ref = "HEAD", write = false) {
  const local = readLocal(root);
  if (!repo) {
    if (write || ref !== "HEAD")
      throw new Error("Use --from <Lody checkout> with --write or --ref.");
    return `Lody ${local.commit}: local files match the lock.\n`;
  }
  if (write && !/^[a-f0-9]{40}$/.test(ref)) {
    throw new Error("Review the preview and pass its full commit id with --ref before writing.");
  }
  const git = (...args: string[]) =>
    NodeChildProcess.execFileSync("git", ["--no-replace-objects", ...args], {
      cwd: repo,
      encoding: "utf8",
    });
  const commit = git("rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`).trim();
  git("merge-base", "--is-ancestor", local.commit, commit);
  if (
    git("ls-tree", "--name-only", commit)
      .split("\n")
      .some((name) => /^notice(?:\.|$)/i.test(name)) ||
    git("show", `${commit}:LICENSE`) !== local.files.LICENSE
  ) {
    throw new Error("Review upstream licensing and notices before updating Lody.");
  }
  const files: Files = {};
  for (const [name, source] of Object.entries(sources)) {
    const entry = git("ls-tree", commit, "--", source);
    if (!entry.startsWith("100644 blob "))
      throw new Error(`Missing or unsupported Lody source: ${source}`);
    files[name] = await importSource(name, source, git("show", `${commit}:${source}`));
  }
  if (lockText(local.commit, files) === local.lock)
    return `No changes in the tracked files at ${commit}.\n`;
  if (commit === local.commit)
    throw new Error("Pinned Lody revision no longer reproduces the lock.");
  const patch = diff(
    { ...local.files, [lockName]: local.lock },
    { ...files, [lockName]: lockText(commit, files) },
  );
  const apply = (...flags: string[]) =>
    NodeChildProcess.execFileSync("git", ["apply", "-p1", `--directory=${folder}`, ...flags], {
      cwd: root,
      input: patch,
    });
  apply("--check");
  if (write) {
    if (readLocal(root).lock !== local.lock) throw new Error("Lody changed during preview.");
    apply();
    readLocal(root);
  }
  return patch;
}

if (import.meta.main) {
  const { values } = NodeUtil.parseArgs({
    options: {
      from: { type: "string" },
      ref: { type: "string" },
      write: { type: "boolean" },
      fetch: { type: "boolean" },
    },
  });
  if (values.fetch && (values.from || values.write))
    throw new Error("Use --fetch to preview before writing.");
  const root = NodePath.resolve(import.meta.dirname, "..");
  const repo = values.fetch
    ? fetchLody(root)
    : (values.from ?? (values.ref ? cachePath(root) : undefined));
  NodeProcess.stdout.write(await syncLody(root, repo, values.ref, values.write));
}
