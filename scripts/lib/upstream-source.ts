// @effect-diagnostics nodeBuiltinImport:off
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";
import * as NodeUtil from "node:util";

type ReadSource = (path: string, revision?: string, encoding?: "utf8" | "base64") => string;

export function defineUpstreamSource(options: {
  name: string;
  url: string;
  folder: string;
  sources: Record<string, string>;
  relatedTree?: { path: string; id: string; label: string };
  adapt: (name: string, source: string, read: ReadSource) => Promise<string>;
}) {
  const { name: project, url: repositoryUrl, folder, sources, adapt } = options;
  const slug = project.toLowerCase();
  const lockName = slug + ".lock.json";
  function cachePath(root: string) {
    const common = NodeChildProcess.execFileSync(
      "git",
      ["rev-parse", "--path-format=absolute", "--git-common-dir"],
      {
        cwd: root,
        encoding: "utf8",
      },
    ).trim();
    return NodePath.join(common, "tianshu-upstreams", slug + ".git");
  }

  function fetch(root: string) {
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
        repositoryUrl,
        repo,
      ]);
    } else {
      const url = NodeChildProcess.execFileSync("git", ["remote", "get-url", "origin"], {
        cwd: repo,
        encoding: "utf8",
      });
      if (url.trim() !== repositoryUrl)
        throw new Error(`Review the cached ${project} origin before fetching.`);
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
        `Local ${project} sources differ from the lock. Move custom behavior into the caller before updating.`,
      );
    }
    return { commit, files, lock };
  }

  function diff(before: Files, after: Files) {
    const cwd = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "tianshu-" + slug + "-"));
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
        throw result.error ?? new Error(result.stderr || `Missing ${project} diff`);
      return result.stdout;
    } finally {
      NodeFS.rmSync(cwd, { recursive: true, force: true });
    }
  }

  async function sync(root: string, repo?: string, ref = "HEAD", write = false) {
    const local = readLocal(root);
    if (!repo) {
      if (write || ref !== "HEAD")
        throw new Error(`Use --from <${project} checkout> with --write or --ref.`);
      return `${project} ${local.commit}: local files match the lock.\n`;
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
      throw new Error(`Review upstream licensing and notices before updating ${project}.`);
    }

    const read: ReadSource = (path, revision = commit, encoding = "utf8") => {
      const entry = git("ls-tree", revision, "--", path);
      if (!entry.startsWith("100644 blob "))
        throw new Error(`Missing or unsupported ${project} source: ${path}`);
      return NodeChildProcess.execFileSync(
        "git",
        ["--no-replace-objects", "show", `${revision}:${path}`],
        { cwd: repo },
      ).toString(encoding);
    };
    const files: Files = {};
    const tree = options.relatedTree;
    const relatedChange =
      tree && git("rev-parse", commit + ":" + tree.path).trim() !== tree.id
        ? `${tree.label} changed at ${commit}. Review and build it separately.\n`
        : "";
    for (const [name, source] of Object.entries(sources)) {
      files[name] = name === "LICENSE" ? read(source) : await adapt(name, source, read);
    }
    if (lockText(local.commit, files) === local.lock)
      return relatedChange + `No changes in the tracked files at ${commit}.\n`;
    if (commit === local.commit)
      throw new Error(`Pinned ${project} revision no longer reproduces the lock.`);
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
      if (readLocal(root).lock !== local.lock)
        throw new Error(`${project} changed during preview.`);
      apply();
      readLocal(root);
    }
    return relatedChange + patch;
  }

  async function run() {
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
    const root = NodePath.resolve(import.meta.dirname, "../..");
    const repo = values.fetch
      ? fetch(root)
      : (values.from ?? (values.ref ? cachePath(root) : undefined));
    NodeProcess.stdout.write(await sync(root, repo, values.ref, values.write));
  }

  return { fetch, sync, run };
}
