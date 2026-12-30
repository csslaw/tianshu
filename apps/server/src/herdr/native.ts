// @effect-diagnostics nodeBuiltinImport:off
import * as NodePath from "node:path";
import { NativeArchive } from "./archive.ts";
import { resumeArgs } from "./almaSessions.ts";
import * as Hash from "effect/Hash";
import {
  HERDR_AGENT_KINDS,
  HerdrError,
  type HerdrAgent,
  type HerdrSnapshot,
} from "@t3tools/contracts";

const TRANSCRIPT_AGENTS = new Set<HerdrAgent>([
  "claude",
  "codex",
  "agy",
  "grok",
  "opencode",
  "pi",
  "omp",
]);
const RELAY_AGENTS = new Set<HerdrAgent>(["claude", "codex", "agy", "grok", "pi", "omp"]);

export function hasTranscriptAgent(agent: HerdrAgent): boolean {
  return TRANSCRIPT_AGENTS.has(agent);
}

function defaultLaunchOptions(agent: HerdrAgent, model: string | null): readonly string[] {
  if (agent === "codex") {
    return [
      "--no-daemon",
      "--sandbox",
      "workspace-write",
      "--ask-for-approval",
      "on-request",
      ...(model ? ["--model", model] : []),
    ];
  }
  if (agent === "claude" || agent === "grok") {
    return ["--permission-mode", "default", ...(model ? ["--model", model] : [])];
  }
  if (agent === "amp") return [];
  return model ? ["--model", model] : [];
}

export interface NativeLaunch {
  readonly owner: string;
  readonly archive?: NativeArchive;
  readonly chatProjectId?: string;
  readonly project?: { readonly binding: string; readonly root: string };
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
export function nativeLaunch(
  env: NodeJS.ProcessEnv,
  attachmentsDir?: string,
): NativeLaunch | undefined {
  const cwd = env.TIANSHU_HERDR_WORKSPACE;
  const owner = env.TIANSHU_HERDR_OWNER;
  if (!cwd || !NodePath.isAbsolute(cwd) || !owner || !env.HC_SOCKET) return undefined;
  const agents: Array<NativeLaunch["agents"][number]> = [];
  for (const agent of HERDR_AGENT_KINDS) {
    const prefix = "TIANSHU_HERDR_" + agent.toUpperCase();
    const program = env[prefix];
    const model = env[prefix + "_MODEL"]?.trim() || null;
    if (
      !program ||
      !NodePath.isAbsolute(program) ||
      (model && !/^[\w][\w./:[\]-]{0,100}$/.test(model))
    )
      continue;
    const options = defaultLaunchOptions(agent, model);
    const home = env[prefix + "_HOME"];
    const routedModel = env[prefix + "_ROUTED_MODEL"];
    agents.push({
      ...(home && NodePath.isAbsolute(home) ? { sessionHome: home } : {}),
      ...(routedModel && /^[\w][\w./:[\]-]{0,100}$/.test(routedModel) ? { routedModel } : {}),
      agent,
      model,
      argv: [program, ...options],
    });
  }
  const project = env.TIANSHU_HERDR_CHAT_PROJECT_ID?.trim();
  if (!agents.length) return undefined;
  const launch: NativeLaunch = {
    cwd,
    owner,
    agents,
    ...(project ? { chatProjectId: project } : {}),
  };
  const root = env.TIANSHU_HERDR_HISTORY_DIR;
  return root && project && NodePath.isAbsolute(root)
    ? { ...launch, archive: new NativeArchive(root, launch, attachmentsDir) }
    : launch;
}

export function launchChoices(config: NativeLaunch): NonNullable<HerdrSnapshot["launch"]> {
  return {
    workspace: NodePath.basename(config.cwd),
    // This detects a moved project in the UI. Only config.cwd determines where the CLI runs.
    ...(config.project ? { projectBinding: config.project.binding } : {}),
    ...(config.chatProjectId
      ? {
          chatProjectId: config.chatProjectId,
          chatRootHash: Hash.string(config.project?.root ?? config.cwd),
        }
      : {}),
    ...(config.archive ? { persistent: true, files: !!config.archive.attachmentsDir } : {}),
    agents: config.agents.map(({ agent, argv, model, routedModel, sessionHome }) => ({
      canRelay: RELAY_AGENTS.has(agent) && !!sessionHome,
      hasTranscript: TRANSCRIPT_AGENTS.has(agent) && !!sessionHome,
      agent,
      launcher: NodePath.basename(argv[0] ?? agent),
      model: routedModel ?? model,
    })),
  };
}

function command(agent: HerdrAgent, argv: readonly string[], session?: string) {
  if (!session) return argv;
  if (agent === "hermes") throw new HerdrError({ reason: "unsupported" });
  const resumed = [argv[0]!, ...resumeArgs(agent, argv.slice(1), session)];
  const expectedExtra = agent === "amp" ? 3 : 2;
  // A changed upstream flag table must never drop a pinned permission or model option.
  if (
    resumed.length !== argv.length + expectedExtra ||
    argv.some((arg, i) => resumed[i] !== arg) ||
    resumed.at(-1) !== session ||
    (agent === "amp" &&
      (resumed[argv.length] !== "threads" || resumed[argv.length + 1] !== "continue"))
  )
    throw new HerdrError({ reason: "unsupported" });
  return resumed;
}

export function launchParams(
  config: NativeLaunch,
  agent: HerdrAgent,
  parent: string | undefined,
  chat?: string,
  session?: string,
) {
  const entry = config.agents.find((item) => item.agent === agent);
  if (!entry) throw new HerdrError({ reason: "unsupported" });
  return {
    cwd: config.cwd,
    argv: command(agent, entry.argv, session),
    labels: { tianshu: config.owner, agent, ...(chat ? { tianshu_chat: chat } : {}) },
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
  session?: string,
) {
  if (!config || row.cwd !== config.cwd || row.labels?.tianshu !== config.owner) return undefined;
  const entry = config.agents.find((a) => a.agent === row.labels?.agent);
  if (!entry) return undefined;
  const expected = command(entry.agent, entry.argv, session);
  return row.argv.length === expected.length && expected.every((arg, i) => row.argv[i] === arg)
    ? entry.agent
    : undefined;
}
