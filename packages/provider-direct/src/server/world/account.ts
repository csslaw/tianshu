// @effect-diagnostics nodeBuiltinImport:off -- The node binds the original desktop account to local legacy files and a stable identity.
import * as DateTime from "effect/DateTime";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import type { DirectCatalog, DirectEntry, DirectModel } from "../client.ts";
import { DirectError, fields, rows, string, strings, type Fields } from "../value.ts";
import type { WorldCall } from "./ipc.ts";

export interface Destination {
  readonly machine?: string;
  readonly hub?: string;
  readonly account?: string;
}
export interface Workbench {
  readonly machine: string;
  readonly node: string;
  readonly home?: string;
  readonly hub: string;
  readonly name: string;
  readonly account: string;
  readonly generation: string;
  readonly assisted: boolean;
  readonly grants: string[];
  readonly models: DirectModel[];
  readonly version?: string;
}

function models(agent: Fields): DirectModel[] {
  const available = fields(agent.models);
  if (available.kind !== "known") return [];
  return rows(available.value).flatMap((row) => {
    const id = string(row.model) ?? string(row.id);
    if (!id) return [];
    const efforts = rows(row.reasoning_efforts).flatMap((e) => string(e.effort) ?? []);
    const current = string(row.default_reasoning_effort);
    const chosen =
      current && efforts.includes(current) ? current : efforts[Math.floor(efforts.length / 2)];
    return [
      {
        id,
        label: string(row.display_name) ?? id,
        isDefault: row.is_default === true,
        efforts,
        ...(chosen ? { defaultEffort: chosen } : {}),
        ...(typeof row.context_window === "number" ? { contextWindow: row.context_window } : {}),
      },
    ];
  });
}

function enabledAgent(agent: Fields) {
  const program = fields(agent.program);
  const login = fields(agent.login);
  const integration = fields(agent.integration);
  return (
    agent.agent === "claude" &&
    agent.workbench === true &&
    integration.kind === "known" &&
    integration.value === "in" &&
    !(program.kind === "known" && fields(program.value).exists !== true) &&
    !(login.kind === "known" && fields(login.value).kind === "logged_out")
  );
}

export function machines(world: Fields, selection: Destination) {
  return rows(fields(world.accounts).hubs).flatMap((h) => {
    const hub = string(h.hub);
    const name = string(h.name);
    if (
      !hub ||
      !name ||
      fields(h.link).kind !== "online" ||
      (selection.hub && selection.hub !== name && selection.hub !== hub)
    )
      return [];
    return strings(h.logins).flatMap((account) => {
      const current = rows(h.accounts).find((a) => a.name === account);
      const generation = string(current?.opened);
      if (
        !generation ||
        current?.locked !== false ||
        (selection.account && selection.account !== account)
      )
        return [];
      return rows(h.members).flatMap((m) => {
        const machine = string(m.name);
        if (
          !machine ||
          m.online !== true ||
          machine === world.here ||
          (selection.machine && selection.machine !== machine)
        )
          return [];
        const own = strings(m.logins).includes(account);
        const assists = rows(h.assists).filter(
          (x) =>
            x.machine === machine &&
            x.account === account &&
            x.agent === "claude" &&
            (x.until == null ||
              Date.parse(String(x.until)) > DateTime.toEpochMillis(DateTime.nowUnsafe())),
        );
        if (!own && !assists.length) return [];
        return [
          {
            hub,
            name,
            account,
            generation,
            machine,
            node: machine + "." + name,
            assisted: !own,
            assists,
          },
        ];
      });
    });
  });
}

export function workbench(world: Fields, agents: Fields, selection: Destination): Workbench {
  const online = machines(world, selection);
  const options = rows(agents.machines).flatMap(({ kind, reply, sourceNode }) => {
    if (kind !== "answered") return [];
    const data = fields(reply);
    return online
      .filter(
        (m) =>
          (!sourceNode || m.node === sourceNode) &&
          (m.machine === data.machine || m.node === data.machine),
      )
      .flatMap(({ assists, ...dest }) =>
        rows(data.agents)
          .filter(enabledAgent)
          .flatMap((a) => {
            const login = fields(a.home);
            const home = login.found === "default" ? undefined : string(login.dir);
            const access = assists.filter((x) => (x.home ?? undefined) === home);
            if (dest.assisted && !access.length) return [];
            const available = models(a);
            if (!available.length) return [];
            const version = string(fields(a.version).value);
            return [
              {
                ...dest,
                models: available,
                grants: access.flatMap((x) => strings(x.grants)),
                ...(version ? { version } : {}),
                ...(home ? { home } : {}),
              },
            ];
          }),
      );
  });
  if (!options.length) throw new DirectError({ reason: "account" });
  if (options.length !== 1) throw new DirectError({ reason: "ambiguous" });
  return options[0]!;
}

export function scope(target: Workbench) {
  return NodeCrypto.createHash("sha256")
    .update(
      JSON.stringify([
        target.hub,
        target.account,
        target.generation,
        target.machine,
        target.home ?? null,
      ]),
    )
    .digest("hex")
    .slice(0, 24);
}

export function targetAccount(t: Workbench) {
  return { hub: t.hub, account: t.account };
}
export function sessionKey(t: Workbench, resident: string) {
  return "world:" + scope(t) + ":" + resident + "@" + t.machine;
}

export function sessions(world: Fields, t: Workbench, cwd: string) {
  const found = new Map<string, DirectEntry>();
  for (const source of rows(fields(world.who).machines)) {
    if (source.kind !== "answered") continue;
    for (const item of rows(fields(source.reply).residents)) {
      const a = fields(item.about);
      const id = string(a.id);
      if (
        !id ||
        a.machine !== t.machine ||
        (a.home ?? undefined) !== t.home ||
        !item.now ||
        item.removed ||
        fields(a.host).agent !== "claude"
      )
        continue;
      const allowed = rows(a.born_as).some(
        (b) =>
          b.hub === t.hub &&
          b.account === t.account &&
          b.generation === t.generation &&
          (!t.assisted ||
            (b.assisted === true && !!string(b.grant) && t.grants.includes(String(b.grant)))),
      );
      if (!allowed) continue;
      const now = fields(item.now);
      const title = string(now.title) ?? string(now.first_words)?.slice(0, 70) ?? id;
      const model = string(a.model);
      const date = [now.since, fields(item.last_action).at, a.born_at].flatMap((v) =>
        typeof v === "string" && Number.isFinite(Date.parse(v)) ? [Date.parse(v)] : [],
      );
      found.set(id, {
        sessionId: sessionKey(t, id),
        cwd,
        title,
        ...(model ? { model } : {}),
        ...(date.length
          ? { updatedAt: DateTime.formatIso(DateTime.makeUnsafe(Math.max(...date))) }
          : {}),
      });
    }
  }
  return found;
}

export async function savedResidents(dir: string) {
  const data = await NodeFSP.readFile(NodePath.join(dir, "acp-sessions.json"), "utf8").catch(
    () => "",
  );
  if (!data) return {};
  try {
    return fields(JSON.parse(data));
  } catch {
    return {};
  }
}

export async function listedResidents(world: Fields, target: Workbench, cwd: string, dir: string) {
  const saved = await savedResidents(dir);
  const aliases = new Map<string, string[]>();
  for (const [id, data] of Object.entries(saved)) {
    const row = fields(data);
    const key = string(row.resident);
    if (!key || row.machine !== target.machine || !id.startsWith("fx-new-")) continue;
    const keys = aliases.get(key) ?? [];
    keys.push(id);
    aliases.set(key, keys);
  }
  return [...sessions(world, target, cwd)].map(([resident, entry]) => ({
    ...entry,
    previousIds: [resident + "@" + target.machine, ...(aliases.get(resident) ?? [])],
  }));
}

export async function residentId(id: string, world: Fields, t: Workbench, legacyDir: string) {
  let key = id;
  if (key.startsWith("fx-new-")) {
    const ref = fields((await savedResidents(legacyDir))[id]);
    if (!string(ref.resident) || !string(ref.machine)) throw new DirectError({ reason: "missing" });
    key = String(ref.resident) + "@" + String(ref.machine);
  }
  const prefix = "world:" + scope(t) + ":";
  if (key.startsWith("world:")) {
    if (!key.startsWith(prefix)) throw new DirectError({ reason: "unauthorized" });
    key = key.slice(prefix.length);
  }
  const resident = key.slice(0, key.lastIndexOf("@"));
  if (!resident || key !== resident + "@" + t.machine || !sessions(world, t, "/").has(resident))
    throw new DirectError({ reason: "missing" });
  return resident;
}

export async function accountSkills(
  call: WorldCall,
  t: Workbench,
  signal: AbortSignal,
): Promise<DirectCatalog["skills"]> {
  const data = await call(
    { call: "skill_files", request: { operation: "list" }, hub: t.name, account: t.account },
    signal,
  );
  return rows(fields(data.result).skills).flatMap((skill) => {
    const name = string(skill.name);
    if (!name || /[\\/\s]/u.test(name)) return [];
    const description = string(skill.description);
    return [
      {
        name,
        enabled: true,
        path: "world://" + scope(t) + "/skills/" + encodeURIComponent(name),
        ...(description ? { description } : {}),
      },
    ];
  });
}
