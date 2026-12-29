// @effect-diagnostics nodeBuiltinImport:off -- Resolve the node's on-disk location even for callers without a live chat.
import * as NodePath from "node:path";
import * as DateTime from "effect/DateTime";
import {
  makeUnavailableUsageLimits,
  makeUsageLimits,
} from "@t3tools/provider-core/server/usageLimits";
import type { ServerProviderUsageLimits } from "@t3tools/contracts";
import { localWorld, type WorldCall } from "./ipc.ts";
import { machines, residentId, workbench, type Destination, type Workbench } from "./account.ts";
import {
  estimateFastctxLogin,
  FASTCTX_FOOTNOTE,
  fastctxLoginSections,
  fastctxWindows,
  parseFastctxAssists,
  parseFastctxLogins,
} from "./fastctxUsage.ts";
import { DirectError, type Fields, fields, rows, string } from "../value.ts";

export interface WorldOptions {
  home: string;
  dataDir?: string;
  legacyDir?: string;
  selection: Destination;
  call?: WorldCall;
}

export function worldOptions(home: string, env: NodeJS.ProcessEnv, config: unknown): WorldOptions {
  const data = fields(config);
  const machine = string(data.machine);
  const account = string(data.account);
  const hub = string(data.hub);
  return {
    home,
    selection: {
      ...(machine ? { machine } : {}),
      ...(account ? { account } : {}),
      ...(hub ? { hub } : {}),
    },
    ...((env.FASTCTX_HOME ?? env.TIANSHU_WORKBENCH_DIR)
      ? { dataDir: env.FASTCTX_HOME ?? env.TIANSHU_WORKBENCH_DIR! }
      : {}),
    ...(env.FASTCTX_WEB_CONF ? { legacyDir: env.FASTCTX_WEB_CONF } : {}),
  };
}

export function access(options: WorldOptions) {
  const call =
    options.call ?? localWorld(options.dataDir ?? NodePath.join(options.home, ".fastctx"));
  const legacy = options.legacyDir ?? NodePath.join(options.home, ".fastctx-web");
  const read = async (signal: AbortSignal) => {
    const world = await call({ call: "world_now" }, signal);
    const nodes = new Set(machines(world, options.selection).map((m) => m.node));
    const reports = await Promise.all(
      [...nodes].map(async (machine) => {
        const info = await call({ call: "agents", machine, at_once: true }, signal);
        const result = rows(info.machines).some((m) => m.kind === "asking")
          ? await call({ call: "agents", machine }, signal)
          : info;
        return rows(result.machines).map((m) => ({ ...m, sourceNode: machine }));
      }),
    );
    const target = workbench(world, { machines: reports.flat() }, options.selection);
    return { world, target };
  };
  const resolve = async (key: string, signal: AbortSignal) => {
    const { world, target } = await read(signal);
    return { target, resident: await residentId(key, world, target, legacy) };
  };
  return { read, resolve, call, legacy };
}

export async function conversationPlan(
  options: WorldOptions,
  id: string,
  signal: AbortSignal,
  update?: { markdown: string; expected: number | null },
) {
  const { call, resolve } = access(options);
  const { target, resident } = await resolve(id, signal);
  const account = {
    hub: target.name,
    account: target.account,
    machine: target.machine,
    owner: resident,
  };
  const reply = await call(
    update ? { call: "plan_write", ...account, ...update } : { call: "plan_read", ...account },
    signal,
  );
  if (!["page", "conflict"].includes(String(fields(reply.result).result)))
    throw new DirectError({ reason: "unconfirmed" });
  return reply;
}

export async function worldUsage(
  call: WorldCall,
  t: Workbench,
  world: Fields,
  signal: AbortSignal,
): Promise<ServerProviderUsageLimits | undefined> {
  if (t.assisted) return undefined;
  const reply = await call({ call: "agent_logins", machine: t.node }, signal);
  const now = DateTime.nowUnsafe();
  const checkedAt = DateTime.formatIso(now);
  const choices = parseFastctxLogins(reply, DateTime.toEpochMillis(now)).filter(
    (l) =>
      l.agent === "claude" && l.machine === t.machine && (t.home ? l.dir === t.home : l.workbench),
  );
  if (choices.length !== 1) return undefined;
  const login = choices[0]!;
  const report =
    login.five || login.week
      ? await call(
          { call: "agent_usage", machine: t.node, agent: login.agent, dir: login.dir },
          signal,
        ).catch(() => undefined)
      : undefined;
  const result = report
    ? estimateFastctxLogin(
        login,
        report,
        [t.hub + "|" + t.account],
        parseFastctxAssists(world, login),
      )
    : undefined;
  const budget = result?.hasUsd ? result.mineCap : undefined;
  const windows = fastctxWindows(login, budget ? result?.mineWeek : undefined, budget);
  return windows.length
    ? {
        ...makeUsageLimits({ checkedAt, windows }),
        sections: fastctxLoginSections(login, result),
        footnote: FASTCTX_FOOTNOTE,
      }
    : makeUnavailableUsageLimits({
        checkedAt,
        reason: "probeFailed",
        message: "No limit readings yet.",
      });
}
