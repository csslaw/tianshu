// @effect-diagnostics nodeBuiltinImport:off -- The native node needs the OS real path and the git common directory of linked checkouts.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeChildProcess from "node:child_process";
import * as NodeUtil from "node:util";
import * as NodePath from "node:path";
import type { Workbench } from "./account.ts";
import { scope } from "./account.ts";
import type { WorldCall } from "./ipc.ts";
import { fields, rows, strings, string, type Fields } from "../value.ts";

const creating = new Map<string, Promise<string | null>>();

function shortName(base: string, existing: Set<string>) {
  const ascii = base
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "");
  const candidate = ascii
    ? /^[a-z]/u.test(ascii)
      ? ascii
      : "p-" + ascii
    : "p-" + NodeCrypto.createHash("sha256").update(base).digest("hex").slice(0, 10);
  for (let i = 1; ; i++) {
    const suffix = i === 1 ? "" : "-" + i;
    const id = candidate.slice(0, 32 - suffix.length).replace(/-+$/u, "") + suffix;
    if (!existing.has(id)) return id;
  }
}

export function matchProject(world: Fields, target: Workbench, root: string) {
  const hub = rows(fields(world.accounts).hubs).find((h) => h.hub === target.hub);
  const granted = new Set(
    rows(hub?.projects)
      .filter((p) => p.owner === target.account || strings(p.granted).includes(target.account))
      .map((p) => p.name),
  );
  const own = shortName(NodePath.basename(root), new Set());
  const hits = rows(world.towns).flatMap((town) => {
    const name = string(town.town);
    if (!name || !granted.has(name)) return [];
    const ix = rows(fields(town.record).places)
      .filter((p) => p.machine === world.here)
      .findIndex((p) => typeof p.path === "string" && NodePath.normalize(p.path) === root);
    return ix < 0 ? [] : [{ name, ix, rank: name === own ? 0 : 1 }];
  });
  return hits.sort((a, b) => a.rank - b.rank || a.ix - b.ix)[0]?.name;
}

export async function projectFor(
  call: WorldCall,
  world: Fields,
  target: Workbench,
  cwd: string,
  home: string,
  signal: AbortSignal,
) {
  const here = string(world.here);
  if (!here || !NodePath.isAbsolute(cwd)) return null;
  const folder = await NodeFSP.realpath(cwd);
  if (folder === home || folder === NodePath.parse(folder).root) return null;
  const common = await NodeUtil.promisify(NodeChildProcess.execFile)(
    "git",
    ["-C", folder, "rev-parse", "--git-common-dir"],
    {
      timeout: 5000,
      signal,
      windowsHide: true,
    },
  ).then(
    (x) => x.stdout.trim(),
    () => null,
  );
  const root =
    common && NodePath.basename(common) === ".git"
      ? NodePath.dirname(NodePath.resolve(folder, common))
      : folder;
  if (root === home || root === NodePath.parse(root).root) return null;
  const matched = matchProject(world, target, folder) ?? matchProject(world, target, root);
  if (matched) return matched;
  const key = scope(target) + "@" + root;
  const pending = creating.get(key);
  if (pending) return pending;
  const create = async () => {
    const name = NodePath.basename(root);
    const town = shortName(name, new Set(rows(world.towns).map((t) => String(t.town))));
    const docs = (await NodeFSP.readdir(root))
      .filter((f) => /^(?:AGENTS|README|CLAUDE|CONTRIBUTING|BRIEF|PROGRESS)\.md$/iu.test(f))
      .slice(0, 6);
    const what = docs.length ? name + " · " + docs.join(", ") : name;
    await call(
      {
        call: "project",
        do: "new",
        town,
        fields: { name, what, places: [{ what: name, machine: here, path: root }] },
        account: target.account,
        hub: target.name,
      },
      signal,
    );
    return town;
  };
  const operation = create().finally(() => creating.delete(key));
  creating.set(key, operation);
  return operation;
}
