// @effect-diagnostics nodeBuiltinImport:off
import * as NodePath from "node:path";
import { NativeArchive } from "./archive.ts";
import { resumeArgs } from "./almaSessions.ts";
import * as Hash from "effect/Hash";
import {
  HERDR_AGENT_KINDS,
  HerdrError,
  HerdrModelId,
  type HerdrAgent,
  type HerdrAgentModel,
  type HerdrEffort,
  type HerdrPermissionMode,
  type HerdrSlashCommand,
  type HerdrSnapshot,
  type HerdrStartOptions,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { AGENT_EFFORTS, AGENT_PERMISSION_SUPPORT } from "./herdrCatalog.ts";

const isValidModelId = Schema.is(HerdrModelId);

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

function permissionArgs(agent: HerdrAgent, mode: HerdrPermissionMode): readonly string[] {
  if (mode === "bypass") {
    switch (agent) {
      case "claude":
      case "agy":
        return ["--dangerously-skip-permissions"];
      case "codex":
        return ["--no-daemon", "--dangerously-bypass-approvals-and-sandbox"];
      case "grok":
        return ["--always-approve"];
      case "opencode":
        return ["--auto"];
      case "pi":
        return ["--approve"];
      case "omp":
        return ["--auto-approve"];
      case "devin":
        return ["--permission-mode", "dangerous"];
      case "amp":
        return ["--dangerously-allow-all"];
      case "hermes":
        return [];
    }
  }
  switch (agent) {
    case "codex":
      return ["--no-daemon", "--sandbox", "workspace-write", "--ask-for-approval", "on-request"];
    case "claude":
    case "grok":
      return ["--permission-mode", "default"];
    case "omp":
      return ["--approval-mode", "always-ask"];
    case "devin":
      return ["--permission-mode", "auto"];
    default:
      return [];
  }
}

function effortArgs(agent: HerdrAgent, effort: HerdrEffort): readonly string[] {
  if (!AGENT_EFFORTS[agent].includes(effort)) throw new HerdrError({ reason: "unsupported" });
  switch (agent) {
    case "claude":
    case "agy":
      return ["--effort", effort];
    case "codex":
      return ["-c", `model_reasoning_effort=${effort}`];
    case "grok":
      return ["--reasoning-effort", effort];
    case "pi":
    case "omp":
      return ["--thinking", effort];
    default:
      throw new HerdrError({ reason: "unsupported" });
  }
}

function buildAgentArgv(
  entry: NativeLaunch["agents"][number],
  options?: HerdrStartOptions,
): readonly string[] {
  const program = entry.argv[0];
  if (!program) throw new HerdrError({ reason: "unsupported" });
  const mode: HerdrPermissionMode = options?.permissionMode ?? "ask";
  if (mode === "bypass" && !AGENT_PERMISSION_SUPPORT[entry.agent]) {
    throw new HerdrError({ reason: "unsupported" });
  }
  const args: string[] = [program, ...permissionArgs(entry.agent, mode)];
  const model = options?.model ?? entry.model;
  if (model && entry.agent !== "amp") {
    if (!isValidModelId(model)) throw new HerdrError({ reason: "unsupported" });
    args.push("--model", model);
  }
  if (options?.effort) {
    args.push(...effortArgs(entry.agent, options.effort));
  }
  return args;
}

export function extractManagedOptions(
  entry: NativeLaunch["agents"][number],
  argv: readonly string[],
  session?: string,
): HerdrStartOptions | undefined {
  const program = entry.argv[0];
  if (!program || argv[0] !== program) return undefined;
  let end = argv.length;
  if (session) {
    if (entry.agent === "hermes") return undefined;
    if (entry.agent === "amp") {
      if (
        end < 4 ||
        argv[end - 3] !== "threads" ||
        argv[end - 2] !== "continue" ||
        argv[end - 1] !== session
      )
        return undefined;
      end -= 3;
    } else {
      const flag =
        entry.agent === "codex"
          ? "resume"
          : entry.agent === "pi" || entry.agent === "opencode"
            ? "--session"
            : "--resume";
      if (end < 3 || argv[end - 2] !== flag || argv[end - 1] !== session) return undefined;
      end -= 2;
    }
  }
  const slice = argv.slice(1, end);
  let permissionMode: HerdrPermissionMode = "ask";
  const askPrefix = permissionArgs(entry.agent, "ask");
  const bypassPrefix = permissionArgs(entry.agent, "bypass");
  let idx = 0;
  if (
    bypassPrefix.length &&
    bypassPrefix.every((part, i) => slice[i] === part) &&
    AGENT_PERMISSION_SUPPORT[entry.agent]
  ) {
    permissionMode = "bypass";
    idx = bypassPrefix.length;
  } else if (askPrefix.length && askPrefix.every((part, i) => slice[i] === part)) {
    permissionMode = "ask";
    idx = askPrefix.length;
  } else if (askPrefix.length > 0) {
    return undefined;
  }
  let model: string | undefined;
  let effort: HerdrEffort | undefined;
  if (slice[idx] === "--model" && slice[idx + 1] && entry.agent !== "amp") {
    if (!isValidModelId(slice[idx + 1]!)) return undefined;
    model = slice[idx + 1]!;
    idx += 2;
  }
  if (idx < slice.length) {
    const rest = slice.slice(idx);
    const candidate =
      (entry.agent === "claude" || entry.agent === "agy") &&
      rest.length === 2 &&
      rest[0] === "--effort"
        ? rest[1]
        : entry.agent === "codex" &&
            rest.length === 2 &&
            rest[0] === "-c" &&
            rest[1]?.startsWith("model_reasoning_effort=")
          ? rest[1].slice("model_reasoning_effort=".length)
          : entry.agent === "grok" && rest.length === 2 && rest[0] === "--reasoning-effort"
            ? rest[1]
            : (entry.agent === "pi" || entry.agent === "omp") &&
                rest.length === 2 &&
                rest[0] === "--thinking"
              ? rest[1]
              : undefined;
    if (!candidate || !AGENT_EFFORTS[entry.agent].includes(candidate as HerdrEffort)) {
      return undefined;
    }
    effort = candidate as HerdrEffort;
  }
  return {
    ...(model ? { model } : {}),
    ...(effort ? { effort } : {}),
    ...(permissionMode === "bypass" ? { permissionMode } : {}),
  };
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
    if (!program || !NodePath.isAbsolute(program) || (model && !isValidModelId(model))) continue;
    const baseEntry: NativeLaunch["agents"][number] = {
      agent,
      model,
      argv: [program],
    };
    const options = buildAgentArgv(baseEntry);
    const home = env[prefix + "_HOME"];
    const routedModel = env[prefix + "_ROUTED_MODEL"];
    agents.push({
      ...(home && NodePath.isAbsolute(home) ? { sessionHome: home } : {}),
      ...(routedModel && isValidModelId(routedModel) ? { routedModel } : {}),
      agent,
      model,
      argv: options,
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

export interface LaunchAgentExtras {
  readonly defaultModel?: string | null;
  readonly defaultEffort?: HerdrEffort | null;
  readonly efforts?: readonly HerdrEffort[];
  readonly supportsPermissionMode?: boolean;
  readonly models?: readonly HerdrAgentModel[];
  readonly commands?: readonly HerdrSlashCommand[];
}

export function launchChoices(
  config: NativeLaunch,
  extras?: Partial<Record<HerdrAgent, LaunchAgentExtras>>,
): NonNullable<HerdrSnapshot["launch"]> {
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
    agents: config.agents.map(({ agent, argv, model, routedModel, sessionHome }) => {
      const extra = extras?.[agent];
      return {
        canRelay: RELAY_AGENTS.has(agent) && !!sessionHome,
        hasTranscript: TRANSCRIPT_AGENTS.has(agent) && !!sessionHome,
        agent,
        launcher: NodePath.basename(argv[0] ?? agent),
        model: routedModel ?? model,
        defaultModel: extra?.defaultModel ?? model,
        defaultEffort: extra?.defaultEffort ?? null,
        efforts: extra?.efforts ?? AGENT_EFFORTS[agent],
        supportsPermissionMode: extra?.supportsPermissionMode ?? AGENT_PERMISSION_SUPPORT[agent],
        ...(extra?.models ? { models: extra.models } : {}),
        ...(extra?.commands ? { commands: extra.commands } : {}),
      };
    }),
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
  options?: HerdrStartOptions,
) {
  const entry = config.agents.find((item) => item.agent === agent);
  if (!entry) throw new HerdrError({ reason: "unsupported" });
  const baseArgv = options ? buildAgentArgv(entry, options) : entry.argv;
  return {
    cwd: config.cwd,
    argv: command(agent, baseArgv, session),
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
  options?: HerdrStartOptions,
) {
  if (!config || row.cwd !== config.cwd || row.labels?.tianshu !== config.owner) return undefined;
  const entry = config.agents.find((a) => a.agent === row.labels?.agent);
  if (!entry) return undefined;
  if (options) {
    const expected = command(entry.agent, buildAgentArgv(entry, options), session);
    return row.argv.length === expected.length && expected.every((arg, i) => row.argv[i] === arg)
      ? entry.agent
      : undefined;
  }
  const exact = command(entry.agent, entry.argv, session);
  if (row.argv.length === exact.length && exact.every((arg, i) => row.argv[i] === arg)) {
    return entry.agent;
  }
  const extracted = extractManagedOptions(entry, row.argv, session);
  if (!extracted) return undefined;
  const expected = command(entry.agent, buildAgentArgv(entry, extracted), session);
  return row.argv.length === expected.length && expected.every((arg, i) => row.argv[i] === arg)
    ? entry.agent
    : undefined;
}
