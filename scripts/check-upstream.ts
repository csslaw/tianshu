// @effect-diagnostics nodeBuiltinImport:off
import * as NodeChildProcess from "node:child_process";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";
import * as NodeUtil from "node:util";
import { fetchLody, syncLody } from "./sync-lody.ts";
import { fetchAlma, syncAlma } from "./sync-alma.ts";
import { syncHerdrCore } from "../integrations/herdr-core/sync.mjs";
import { syncRemoteClient } from "../integrations/remote-client/sync.mjs";

type Selection = { pick?: string; recent?: string; path?: string; compare?: string };
const upstream = "refs/remotes/upstream/main";

function git(root: string, ...args: string[]) {
  return NodeChildProcess.execFileSync("git", args, {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 8 * 1024 * 1024,
  }).trim();
}

function preview(root: string, head: string, revision: string, single: boolean) {
  const base = single ? [`--merge-base=${revision}^`] : [];
  // merge-tree writes Git objects only. Exit 1 carries conflict paths, other failures have no verdict.
  const result = NodeChildProcess.spawnSync(
    "git",
    ["merge-tree", "--write-tree", "--name-only", "--no-messages", "-z", ...base, head, revision],
    { cwd: root, encoding: "utf8", maxBuffer: 8 * 1024 * 1024 },
  );
  if (result.status !== 0 && result.status !== 1) {
    throw result.error ?? new Error(result.stderr || "git merge-tree failed");
  }
  const [tree, ...names] = result.stdout.split("\0");
  const conflicts = names.filter(Boolean);
  if (!tree || (result.status === 1 && !conflicts.length))
    throw new Error("Incomplete merge-tree output");
  const status =
    result.status === 1
      ? "conflict"
      : tree === git(root, "rev-parse", `${head}^{tree}`)
        ? "unchanged"
        : "clean";
  return { revision, status, conflicts, subject: git(root, "log", "-1", "--format=%s", revision) };
}

function compareConflicts(root: string, revision: string, check: ReturnType<typeof preview>) {
  const previous = new Set(preview(root, revision, check.revision, false).conflicts);
  const current = new Set(check.conflicts);
  return {
    revision,
    count: previous.size,
    added: [...current.difference(previous)],
    removed: [...previous.difference(current)],
  };
}

export function inspectT3(root: string, { pick, recent, path, compare }: Selection) {
  if (pick !== undefined && recent !== undefined) throw new Error("Choose --pick or --recent.");
  if (path !== undefined && recent === undefined) throw new Error("--path requires --recent.");
  if (recent !== undefined && !/^([1-9]|1[0-9]|20)$/.test(recent))
    throw new Error("Use --recent 1..20.");
  const head = git(root, "rev-parse", "--verify", "HEAD");
  const tip = git(root, "rev-parse", "--verify", upstream);
  const base = git(root, "merge-base", head, tip);
  let previous: string | undefined;
  if (compare !== undefined) {
    if (pick !== undefined || recent !== undefined)
      throw new Error("--compare requires a full merge preview.");
    if (!/^[a-f0-9]{7,40}$/.test(compare))
      throw new Error("Use a Tianshu commit id with --compare.");
    previous = git(root, "rev-parse", "--verify", `${compare}^{commit}`);
    git(root, "merge-base", "--is-ancestor", previous, head);
  }
  let revisions = [tip];
  if (pick !== undefined) {
    if (!/^[a-f0-9]{7,40}$/.test(pick)) throw new Error("Use a T3 commit id with --pick.");
    const revision = git(root, "rev-parse", "--verify", `${pick}^{commit}`);
    git(root, "merge-base", "--is-ancestor", revision, tip);
    if (git(root, "rev-list", "--parents", "-1", revision).split(" ").length !== 2) {
      throw new Error("Choose a single-parent commit.");
    }
    revisions = [revision];
  } else if (recent !== undefined) {
    revisions = git(
      root,
      "--literal-pathspecs",
      "log",
      "--no-merges",
      "--min-parents=1",
      "--format=%H",
      "-n",
      recent,
      `${head}..${tip}`,
      "--",
      ...(path ? [path] : []),
    )
      .split("\n")
      .filter(Boolean);
  }
  const count = git(root, "rev-list", "--count", `${head}..${tip}`);
  const checks = revisions.map((rev) =>
    preview(root, head, rev, pick !== undefined || recent !== undefined),
  );
  return {
    head,
    tip,
    base,
    count,
    checks,
    comparison: previous && checks[0] ? compareConflicts(root, previous, checks[0]) : undefined,
  };
}

if (import.meta.main) {
  const { values } = NodeUtil.parseArgs({
    options: {
      pick: { type: "string" },
      recent: { type: "string" },
      compare: { type: "string" },
      path: { type: "string" },
      fetch: { type: "boolean" },
      lody: { type: "string" },
      alma: { type: "string" },
    },
  });
  const root = NodePath.resolve(import.meta.dirname, "..");
  if (values.fetch) {
    const url = git(root, "remote", "get-url", "upstream");
    if (!/^(https:\/\/github\.com\/|git@github\.com:)pingdotgg\/t3code(\.git)?$/i.test(url)) {
      throw new Error("Check the upstream remote. Expected pingdotgg/t3code on GitHub.");
    }
    git(
      root,
      "fetch",
      "--quiet",
      "--no-tags",
      "--no-write-fetch-head",
      "--no-recurse-submodules",
      "upstream",
      `refs/heads/main:${upstream}`,
    );
  }
  const lody = values.lody ?? (values.fetch ? fetchLody(root) : undefined);
  NodeProcess.stdout.write(await syncLody(root, lody));
  NodeProcess.stdout.write(
    await syncAlma(root, values.alma ?? (values.fetch ? fetchAlma(root) : undefined)),
  );
  NodeProcess.stdout.write(await syncHerdrCore(root, { fetch: !!values.fetch }));
  NodeProcess.stdout.write(await syncRemoteClient(root, { fetch: !!values.fetch }));
  const { head, tip, base, count, checks, comparison } = inspectT3(root, values);
  const report = (line: string) => NodeProcess.stdout.write(line + "\n");
  report(
    `Tianshu HEAD ${head} (committed files only)\nT3 main ${tip}\nBase ${base} · ${count} upstream commits outside HEAD`,
  );
  report(
    values.pick || values.recent
      ? "Each patch is checked independently against HEAD."
      : "Full upstream merge preview.",
  );
  for (const check of checks) {
    report(`${check.status} ${check.revision} ${check.subject}`);
    if (check.conflicts.length) {
      report(`  ${check.conflicts.length} conflicting paths. Showing up to 12.`);
      for (const path of check.conflicts.slice(0, 12)) report(`  ${JSON.stringify(path)}`);
    }
  }
  if (comparison) {
    const { revision, count: prior, added, removed } = comparison;
    report(
      `Compared with Tianshu ${revision} (same T3 tip, ${prior} conflicting paths): +${added.length} -${removed.length}`,
    );
    for (const path of added) report(`  + ${JSON.stringify(path)}`);
    for (const path of removed) report(`  - ${JSON.stringify(path)}`);
  }
  if (checks.some((check) => check.status === "conflict")) process.exitCode = 1;
}
