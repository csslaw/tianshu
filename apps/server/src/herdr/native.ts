// @effect-diagnostics nodeBuiltinImport:off
import * as NodePath from "node:path";
import * as Hash from "effect/Hash";
import { HerdrError, type HerdrAgent, type HerdrSnapshot } from "@t3tools/contracts";

export interface NativeLaunch {
  readonly owner: string;
  readonly chatProjectId?: string;
  readonly cwd: string;
  readonly agents: ReadonlyArray<{
    readonly agent: HerdrAgent;
    readonly argv: readonly string[];
    readonly model: string | null;
    readonly routedModel?: string;
    readonly sessionHome?: string;
  }>;
}

// Launchers, account routing and the workspace are pinned by the host of a separate Core.
export function nativeLaunch(env: NodeJS.ProcessEnv): NativeLaunch | undefined {
  const cwd = env.TIANSHU_HERDR_WORKSPACE;
  const owner = env.TIANSHU_HERDR_OWNER;
  if (!cwd || !NodePath.isAbsolute(cwd) || !owner || !env.HC_SOCKET) return undefined;
  const agents: Array<NativeLaunch["agents"][number]> = [];
  for (const agent of ["claude", "codex"] as const) {
    const prefix = "TIANSHU_HERDR_" + agent.toUpperCase();
    const program = env[prefix];
    const model = env[prefix + "_MODEL"]?.trim() || null;
    if (
      !program ||
      !NodePath.isAbsolute(program) ||
      (model && !/^[\w][\w./:[\]-]{0,100}$/.test(model))
    )
      continue;
    const options =
      agent === "codex"
        ? ["--no-daemon", "--sandbox", "workspace-write", "--ask-for-approval", "on-request"]
        : ["--permission-mode", "default"];
    const home = env[prefix + "_HOME"];
    const routedModel = env[prefix + "_ROUTED_MODEL"];
    agents.push({
      ...(home && NodePath.isAbsolute(home) ? { sessionHome: home } : {}),
      ...(routedModel && /^[\w][\w./:[\]-]{0,100}$/.test(routedModel) ? { routedModel } : {}),
      agent,
      model,
      argv: [program, ...options, ...(model ? ["--model", model] : [])],
    });
  }
  const project = env.TIANSHU_HERDR_CHAT_PROJECT_ID?.trim();
  return agents.length
    ? { cwd, owner, agents, ...(project ? { chatProjectId: project } : {}) }
    : undefined;
}

export function launchChoices(config: NativeLaunch): NonNullable<HerdrSnapshot["launch"]> {
  return {
    workspace: NodePath.basename(config.cwd),
    // This detects a moved project in the UI. Only config.cwd determines where the CLI runs.
    ...(config.chatProjectId
      ? { chatProjectId: config.chatProjectId, chatRootHash: Hash.string(config.cwd) }
      : {}),
    agents: config.agents.map(({ agent, argv, model, routedModel, sessionHome }) => ({
      canRelay: !!sessionHome,
      agent,
      launcher: NodePath.basename(argv[0] ?? agent),
      model: routedModel ?? model,
    })),
  };
}

export function launchParams(config: NativeLaunch, agent: HerdrAgent, parent: string | undefined) {
  const entry = config.agents.find((item) => item.agent === agent);
  if (!entry) throw new HerdrError({ reason: "unsupported" });
  return {
    cwd: config.cwd,
    argv: entry.argv,
    labels: { tianshu: config.owner, agent },
    size: { cols: 100, rows: 32 },
    // An automatic parent note can itself start a paid turn. The user explicitly sends reports.
    no_notify: true,
    ...(parent ? { parent } : { no_parent: true }),
  };
}

export function managedAgent(
  config: NativeLaunch | undefined,
  row: {
    readonly argv: readonly string[];
    readonly cwd: string;
    readonly labels?: Readonly<Record<string, string>>;
  },
) {
  if (!config || row.cwd !== config.cwd || row.labels?.tianshu !== config.owner) return undefined;
  return config.agents.find(
    ({ agent, argv }) =>
      row.labels?.agent === agent &&
      row.argv.length === argv.length &&
      argv.every((arg, index) => row.argv[index] === arg),
  )?.agent;
}
