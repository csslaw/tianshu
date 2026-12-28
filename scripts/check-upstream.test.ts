// @effect-diagnostics nodeBuiltinImport:off
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect, it } from "vite-plus/test";

import { inspectT3 } from "./check-upstream.ts";
import { syncLody } from "./sync-lody.ts";
import { syncAlma } from "./sync-alma.ts";

function checkout() {
  const root = NodeFS.realpathSync(
    NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "upstream fixture ")),
  );
  const git = (...args: string[]) =>
    NodeChildProcess.execFileSync("git", args, {
      cwd: root,
      encoding: "utf8",
      env: Object.fromEntries(
        Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")),
      ),
    }).trim();
  git("init", "-q", "-b", "local");
  git("config", "user.name", "Fixture");
  git("config", "user.email", "fixture@example.invalid");
  git("config", "commit.gpgsign", "false");
  function write(path: string, text: string) {
    const dest = NodePath.join(root, path);
    NodeFS.mkdirSync(NodePath.dirname(dest), { recursive: true });
    NodeFS.writeFileSync(dest, text);
  }
  function commit(subject: string) {
    git("add", ".");
    git("commit", "-qm", subject);
    return git("rev-parse", "HEAD");
  }
  return {
    root,
    git,
    write,
    commit,
    [Symbol.dispose]() {
      NodeFS.rmSync(root, { recursive: true, force: true });
    },
  };
}

it("previews each T3 change against the same committed tree and leaves local edits untouched", () => {
  using source = checkout();
  source.write("shared.txt", "base\n");
  source.commit("base");
  source.git("switch", "-qc", "other");
  source.write("shared.txt", "upstream\n");
  source.write("new feature.txt", "upstream feature\n");
  const conflict = source.commit("conflict");
  source.write("new.txt", "extra\n");
  const clean = source.commit("clean");
  source.git("update-ref", "refs/remotes/upstream/main", clean);
  source.git("switch", "-q", "local");
  source.write("new feature.txt", "local feature\n");
  const before = source.commit("local implementation");
  source.write("new feature.txt", "upstream feature\n");
  source.write("shared.txt", "fork\n");
  const head = source.commit("fork");
  source.write("shared.txt", "draft\n");
  const status = source.git("status", "--porcelain");
  expect(inspectT3(source.root, {}).checks[0]?.conflicts).toEqual(["shared.txt"]);
  expect(inspectT3(source.root, { compare: before }).comparison).toEqual({
    revision: before,
    count: 1,
    added: ["shared.txt"],
    removed: ["new feature.txt"],
  });
  expect(() => inspectT3(source.root, { compare: clean })).toThrow();
  expect(() => inspectT3(source.root, { compare: before, recent: "2" })).toThrow();
  expect(inspectT3(source.root, { recent: "2" }).checks).toMatchObject([
    { revision: clean, status: "clean" },
    { revision: conflict, status: "conflict" },
  ]);
  expect(inspectT3(source.root, { pick: clean }).checks[0]?.status).toBe("clean");
  expect(inspectT3(source.root, { recent: "2", path: "new.txt" }).checks).toHaveLength(1);
  expect(() => inspectT3(source.root, { pick: head })).toThrow();
  expect(source.git("rev-parse", "HEAD")).toBe(head);
  expect(source.git("status", "--porcelain")).toBe(status);
  expect(NodeFS.readFileSync(NodePath.join(source.root, "shared.txt"), "utf8")).toBe("draft\n");
});

it("keeps the Alma renderer reproducible and isolates it from workbench edits", async () => {
  using app = checkout();
  const root = NodePath.resolve(import.meta.dirname, "..");
  const folder = "apps/web/src/alma/upstream";
  NodeFS.cpSync(NodePath.join(root, folder), NodePath.join(app.root, folder), { recursive: true });
  app.write("apps/web/src/alma/local.css", "/* a local rule */");
  await expect(syncAlma(app.root)).resolves.toContain("match the lock");
  app.write(`${folder}/palette.css`, "/* local edit */");
  await expect(syncAlma(app.root)).rejects.toThrow("differ from the lock");
});

it("previews the Lody patch, pins the reviewed commit and stops on source or dependency drift", async () => {
  using app = checkout();
  using source = checkout();
  const root = NodePath.resolve(import.meta.dirname, "..");
  const folder = "apps/web/src/dailyNotes/lody";
  const target = NodePath.join(app.root, folder);
  const lock = NodePath.join(target, "lody.lock.json");
  await expect(syncLody(root)).resolves.toContain("match the lock");
  NodeFS.cpSync(NodePath.join(root, folder), target, { recursive: true });
  const config = JSON.parse(NodeFS.readFileSync(lock, "utf8"));
  for (const file of Object.keys(config.files)) {
    const text = NodeFS.readFileSync(NodePath.join(target, file), "utf8");
    if (file === "LICENSE") source.write("LICENSE", text);
    else {
      const path = text.split("\n")[0]?.split(": ")[1];
      if (!path?.startsWith("packages/")) throw new Error(`Missing provenance for ${file}`);
      source.write(path, "export const row = 1;\n");
    }
  }
  config.commit = source.commit("initial");
  const original = JSON.stringify(config, null, 2) + "\n";
  NodeFS.writeFileSync(lock, original);
  const upstream = "packages/components/src/components/today/today-dnd.ts";
  source.write(upstream, "export const row = 2;\n");
  const pin = source.commit("editor");
  const patch = await syncLody(app.root, source.root);
  expect(patch).toContain(pin);
  expect(NodeFS.readFileSync(lock, "utf8")).toBe(original);
  await expect(syncLody(app.root, source.root, "HEAD", true)).rejects.toThrow("full commit id");
  source.write("NOTICE", "Review this change");
  source.commit("notice");
  await expect(syncLody(app.root, source.root)).rejects.toThrow("licensing");
  expect(await syncLody(app.root, source.root, pin, true)).toBe(patch);
  expect(await syncLody(app.root, source.root, pin)).toContain("No changes");
  source.git("rm", "-q", "NOTICE");
  source.write(upstream, "import 'new-dependency';\n");
  const unreviewed = source.commit("new dependency");
  await expect(syncLody(app.root, source.root, unreviewed, true)).rejects.toThrow(
    "Unexpected import",
  );
  expect(await syncLody(app.root)).toContain(pin);
  NodeFS.appendFileSync(NodePath.join(target, "today-dnd.ts"), "// local edit\n");
  await expect(syncLody(app.root, source.root, pin, true)).rejects.toThrow("differ from the lock");
});
