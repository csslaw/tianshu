// @effect-diagnostics nodeBuiltinImport:off
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import {
  HERDR_EFFORT_LEVELS,
  HerdrModelId,
  type HerdrAgent,
  type HerdrAgentModel,
  type HerdrEffort,
  type ServerProvider,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";

const execFile = NodeUtil.promisify(NodeChildProcess.execFile);
const isValidModelId = Schema.is(HerdrModelId);
const EFFORT_SET = new Set<string>(HERDR_EFFORT_LEVELS);
const SLOW_TTL_MS = 10 * 60 * 1000;
const FAST_TTL_MS = 60 * 1000;
const MAX_MODELS = 120;

export const AGENT_EFFORTS: Record<HerdrAgent, readonly HerdrEffort[]> = {
  claude: ["low", "medium", "high", "xhigh", "max"],
  codex: ["low", "medium", "high", "xhigh", "max"],
  agy: ["low", "medium", "high", "xhigh", "max"],
  grok: ["low", "medium", "high", "xhigh"],
  opencode: [],
  pi: ["off", "minimal", "low", "medium", "high", "xhigh", "max"],
  omp: ["off", "minimal", "low", "medium", "high", "xhigh", "max"],
  amp: [],
  devin: [],
  hermes: [],
};

export const AGENT_PERMISSION_SUPPORT: Record<HerdrAgent, boolean> = {
  claude: true,
  codex: true,
  agy: true,
  grok: true,
  opencode: true,
  pi: true,
  omp: true,
  amp: true,
  devin: true,
  hermes: false,
};

const CLAUDE_ALIASES: readonly HerdrAgentModel[] = [
  { id: "opus", label: "Opus" },
  { id: "sonnet", label: "Sonnet" },
  { id: "haiku", label: "Haiku" },
  { id: "fable", label: "Fable" },
  { id: "opusplan", label: "Opus Plan" },
  { id: "opus[1m]", label: "Opus (1M)" },
  { id: "sonnet[1m]", label: "Sonnet (1M)" },
];

export interface AgentCatalogResult {
  readonly defaultModel: string | null;
  readonly defaultEffort: HerdrEffort | null;
  readonly efforts: readonly HerdrEffort[];
  readonly supportsPermissionMode: boolean;
  readonly models: readonly HerdrAgentModel[];
}

interface DiskCacheEntry {
  readonly at: number;
  readonly models: readonly HerdrAgentModel[];
  readonly defaultModel?: string | null;
  readonly defaultEffort?: HerdrEffort | null;
}

function asEffort(raw: unknown): HerdrEffort | undefined {
  if (typeof raw !== "string") return undefined;
  const value = raw.trim().toLowerCase();
  return EFFORT_SET.has(value) ? (value as HerdrEffort) : undefined;
}

function obj(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function readText(file: string): string | null {
  try {
    const stat = NodeFS.lstatSync(file);
    if (!stat.isFile() || stat.size > 4 * 1024 * 1024) return null;
    return NodeFS.readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

function readJson(file: string): Record<string, unknown> | null {
  const raw = readText(file);
  if (!raw) return null;
  try {
    return obj(JSON.parse(raw));
  } catch {
    return null;
  }
}

function dedupeModels(items: readonly HerdrAgentModel[]): HerdrAgentModel[] {
  const seen = new Set<string>();
  const out: HerdrAgentModel[] = [];
  for (const item of items) {
    if (!isValidModelId(item.id) || seen.has(item.id)) continue;
    seen.add(item.id);
    out.push({
      id: item.id,
      ...(item.label ? { label: item.label.slice(0, 160) } : {}),
      ...(item.group ? { group: item.group.slice(0, 80) } : {}),
      ...(item.efforts !== undefined ? { efforts: item.efforts } : {}),
      ...(item.defaultEffort ? { defaultEffort: item.defaultEffort } : {}),
    });
    if (out.length >= MAX_MODELS) break;
  }
  return out;
}

function tomlValue(raw: string, key: string): string | undefined {
  const re = new RegExp(`^\\s*${key}\\s*=\\s*["']([^"']+)["']`, "m");
  return re.exec(raw)?.[1]?.trim() || undefined;
}

export function parseClaudeSettingsModels(settings: Record<string, unknown> | null): {
  models: HerdrAgentModel[];
  defaultModel: string | null;
  defaultEffort: HerdrEffort | null;
} {
  const env = obj(settings?.env);
  const aliasTargets: Record<string, { model?: string | undefined; name?: string | undefined }> = {
    opus: {
      model:
        typeof env.ANTHROPIC_DEFAULT_OPUS_MODEL === "string"
          ? env.ANTHROPIC_DEFAULT_OPUS_MODEL
          : undefined,
      name:
        typeof env.ANTHROPIC_DEFAULT_OPUS_MODEL_NAME === "string"
          ? env.ANTHROPIC_DEFAULT_OPUS_MODEL_NAME
          : undefined,
    },
    sonnet: {
      model:
        typeof env.ANTHROPIC_DEFAULT_SONNET_MODEL === "string"
          ? env.ANTHROPIC_DEFAULT_SONNET_MODEL
          : undefined,
      name:
        typeof env.ANTHROPIC_DEFAULT_SONNET_MODEL_NAME === "string"
          ? env.ANTHROPIC_DEFAULT_SONNET_MODEL_NAME
          : undefined,
    },
    haiku: {
      model:
        typeof env.ANTHROPIC_DEFAULT_HAIKU_MODEL === "string"
          ? env.ANTHROPIC_DEFAULT_HAIKU_MODEL
          : undefined,
      name:
        typeof env.ANTHROPIC_DEFAULT_HAIKU_MODEL_NAME === "string"
          ? env.ANTHROPIC_DEFAULT_HAIKU_MODEL_NAME
          : undefined,
    },
  };
  const models: HerdrAgentModel[] = CLAUDE_ALIASES.map((entry) => {
    const mapped = aliasTargets[entry.id];
    const label = mapped?.name || mapped?.model || entry.label;
    return {
      id: entry.id,
      ...(label ? { label } : {}),
      efforts: AGENT_EFFORTS.claude,
    };
  });
  const defaultModel =
    typeof settings?.model === "string" && isValidModelId(settings.model.trim())
      ? settings.model.trim()
      : null;
  const defaultEffort = asEffort(settings?.effortLevel) ?? null;
  return { models: dedupeModels(models), defaultModel, defaultEffort };
}

export function parseCodexCatalog(
  catalogJson: Record<string, unknown> | null,
  configToml: string | null,
): {
  models: HerdrAgentModel[];
  defaultModel: string | null;
  defaultEffort: HerdrEffort | null;
} {
  const rawModels = Array.isArray(catalogJson?.models) ? catalogJson.models : [];
  const models: HerdrAgentModel[] = [];
  for (const raw of rawModels) {
    const item = obj(raw);
    const id = typeof item.slug === "string" ? item.slug.trim() : "";
    if (!id || !isValidModelId(id)) continue;
    const label =
      typeof item.display_name === "string" && item.display_name.trim()
        ? item.display_name.trim()
        : undefined;
    const levelsRaw = Array.isArray(item.supported_reasoning_levels)
      ? item.supported_reasoning_levels
      : [];
    const efforts = levelsRaw
      .map((entry) => (typeof entry === "string" ? asEffort(entry) : asEffort(obj(entry).effort)))
      .filter((e): e is HerdrEffort => e !== undefined);
    const defaultEffort = asEffort(item.default_reasoning_level);
    models.push({
      id,
      ...(label ? { label } : {}),
      ...(efforts.length ? { efforts } : {}),
      ...(defaultEffort ? { defaultEffort } : {}),
    });
  }
  const configuredModel = configToml ? tomlValue(configToml, "model") : undefined;
  const defaultModel =
    configuredModel && isValidModelId(configuredModel) ? configuredModel : (models[0]?.id ?? null);
  const configuredEffort = configToml
    ? asEffort(tomlValue(configToml, "model_reasoning_effort"))
    : undefined;
  return {
    models: dedupeModels(models),
    defaultModel,
    defaultEffort:
      configuredEffort ?? models.find((m) => m.id === defaultModel)?.defaultEffort ?? null,
  };
}

export function parseGrokCatalog(
  catalogJson: Record<string, unknown> | null,
  configToml: string | null,
): {
  models: HerdrAgentModel[];
  defaultModel: string | null;
  defaultEffort: HerdrEffort | null;
} {
  const modelsField = catalogJson?.models;
  const entries: Array<{ id?: string; raw: Record<string, unknown> }> = Array.isArray(modelsField)
    ? modelsField.map((raw) => ({ raw: obj(raw) }))
    : modelsField && typeof modelsField === "object"
      ? Object.entries(modelsField as Record<string, unknown>).map(([key, raw]) => ({
          id: key,
          raw: obj(raw),
        }))
      : [];
  const models: HerdrAgentModel[] = [];
  for (const entry of entries) {
    const info = Object.keys(obj(entry.raw.info)).length ? obj(entry.raw.info) : entry.raw;
    const id =
      (typeof info.id === "string" && info.id.trim()) ||
      (typeof info.slug === "string" && info.slug.trim()) ||
      entry.id?.trim() ||
      "";
    if (!id || !isValidModelId(id) || info.hidden === true) continue;
    const label = typeof info.name === "string" && info.name.trim() ? info.name.trim() : undefined;
    const effortsRaw = Array.isArray(info.reasoning_efforts) ? info.reasoning_efforts : [];
    const efforts: HerdrEffort[] = [];
    let modelDefaultEffort: HerdrEffort | undefined;
    for (const effRaw of effortsRaw) {
      if (typeof effRaw === "string") {
        const eff = asEffort(effRaw);
        if (eff) efforts.push(eff);
      } else {
        const effObj = obj(effRaw);
        const eff = asEffort(effObj.id ?? effObj.value);
        if (eff) {
          efforts.push(eff);
          if (effObj.default === true) modelDefaultEffort = eff;
        }
      }
    }
    models.push({
      id,
      ...(label ? { label } : {}),
      efforts: efforts.length ? efforts : AGENT_EFFORTS.grok,
      ...(modelDefaultEffort ? { defaultEffort: modelDefaultEffort } : {}),
    });
  }
  const configuredModel = configToml ? tomlValue(configToml, "model") : undefined;
  const defaultModel =
    configuredModel && isValidModelId(configuredModel) ? configuredModel : (models[0]?.id ?? null);
  const defaultEffort = configToml
    ? (asEffort(tomlValue(configToml, "reasoning_effort")) ?? null)
    : (models.find((m) => m.id === defaultModel)?.defaultEffort ?? null);
  return { models: dedupeModels(models), defaultModel, defaultEffort };
}

export function parseAgyModelsOutput(stdout: string): HerdrAgentModel[] {
  const models: HerdrAgentModel[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("Fetching ")) continue;
    const tab = trimmed.indexOf("\t");
    const id = (tab >= 0 ? trimmed.slice(0, tab) : (trimmed.split(/\s+/)[0] ?? "")).trim();
    if (!id || !isValidModelId(id)) continue;
    const label = tab >= 0 ? trimmed.slice(tab + 1).trim() : undefined;
    const encodedEffort = /-(low|medium|high|xhigh|max)$/i.test(id);
    models.push({
      id,
      ...(label ? { label } : {}),
      efforts: encodedEffort ? [] : AGENT_EFFORTS.agy,
    });
  }
  return dedupeModels(models);
}

export function parseOpencodeModelsOutput(stdout: string): HerdrAgentModel[] {
  const models: HerdrAgentModel[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    const id = line.trim();
    if (!id || !id.includes("/") || !isValidModelId(id)) continue;
    const slash = id.indexOf("/");
    models.push({
      id,
      group: id.slice(0, slash),
      label: id.slice(slash + 1),
      efforts: [],
    });
  }
  return dedupeModels(models);
}

export function parsePiModelsOutput(stdout: string): HerdrAgentModel[] {
  const models: HerdrAgentModel[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || /^provider\s+model\b/i.test(trimmed) || /^[-─]+/.test(trimmed)) continue;
    const cols = trimmed.split(/\s+/);
    if (cols.length < 2) continue;
    const provider = cols[0]!;
    const model = cols[1]!;
    const id = model.includes("/") ? model : `${provider}/${model}`;
    if (!isValidModelId(id)) continue;
    const thinking = cols.length >= 5 && cols[4]?.toLowerCase() === "no" ? [] : AGENT_EFFORTS.pi;
    models.push({
      id,
      group: provider,
      label: model,
      efforts: thinking,
    });
  }
  return dedupeModels(models);
}

function parseOmpModelsOutput(stdout: string): HerdrAgentModel[] {
  try {
    const parsed = JSON.parse(stdout) as unknown;
    const list = Array.isArray(parsed)
      ? parsed
      : Array.isArray(obj(parsed).models)
        ? (obj(parsed).models as unknown[])
        : [];
    const models: HerdrAgentModel[] = [];
    for (const raw of list) {
      const item = obj(raw);
      const id =
        typeof item.id === "string" ? item.id.trim() : typeof raw === "string" ? raw.trim() : "";
      if (!id || !isValidModelId(id)) continue;
      const label =
        typeof item.label === "string"
          ? item.label
          : typeof item.name === "string"
            ? item.name
            : undefined;
      models.push({ id, ...(label ? { label } : {}), efforts: AGENT_EFFORTS.omp });
    }
    return dedupeModels(models);
  } catch {
    return [];
  }
}

function extractFromProvider(
  agent: HerdrAgent,
  providers: readonly ServerProvider[] | undefined,
): {
  models: HerdrAgentModel[];
  defaultModel: string | null;
  defaultEffort: HerdrEffort | null;
} | null {
  if (!providers?.length) return null;
  const driverMap: Partial<Record<HerdrAgent, readonly string[]>> = {
    claude: ["claudeAgent"],
    codex: ["codex"],
    agy: ["agy", "antigravity"],
    grok: ["grok"],
    opencode: ["opencode"],
    pi: ["pi"],
  };
  const drivers = driverMap[agent];
  if (!drivers) return null;
  const provider = providers.find(
    (p) => p.enabled && drivers.includes(p.driver) && p.models.length > 0,
  );
  if (!provider) return null;
  const models: HerdrAgentModel[] = [];
  let defaultModel: string | null = null;
  let defaultEffort: HerdrEffort | null = null;
  for (const m of provider.models) {
    if (!isValidModelId(m.slug)) continue;
    const descriptors = m.capabilities?.optionDescriptors ?? [];
    const effortDesc = descriptors.find((d) => d.id === "effort" || d.id === "reasoningEffort");
    let efforts: HerdrEffort[] | undefined;
    let modelDefaultEffort: HerdrEffort | undefined;
    if (effortDesc && effortDesc.type === "select") {
      efforts = effortDesc.options
        .map((o) => asEffort(o.id))
        .filter((e): e is HerdrEffort => e !== undefined);
      const def =
        effortDesc.options.find((o) => o.isDefault)?.id ??
        (typeof effortDesc.currentValue === "string" ? effortDesc.currentValue : undefined);
      modelDefaultEffort = asEffort(def);
    } else if (agent === "agy" && /-(low|medium|high|xhigh|max)$/i.test(m.slug)) {
      efforts = [];
    }
    if (m.isDefault) {
      defaultModel = m.slug;
      defaultEffort = modelDefaultEffort ?? null;
    }
    models.push({
      id: m.slug,
      ...(m.name ? { label: m.name } : {}),
      ...(efforts !== undefined ? { efforts } : {}),
      ...(modelDefaultEffort ? { defaultEffort: modelDefaultEffort } : {}),
    });
  }
  return {
    models: dedupeModels(models),
    defaultModel: defaultModel ?? models[0]?.id ?? null,
    defaultEffort,
  };
}

function cleanCliEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(env)) {
    const upper = key.toUpperCase();
    if (
      upper.startsWith("ANTIGRAVITY_") ||
      upper.startsWith("AGY_") ||
      upper === "HTTP_PROXY" ||
      upper === "HTTPS_PROXY" ||
      upper === "ALL_PROXY" ||
      upper === "NO_PROXY"
    ) {
      continue;
    }
    out[key] = value;
  }
  return out;
}

export class HerdrCatalogService {
  private readonly cache = new Map<string, DiskCacheEntry>();
  private readonly inFlight = new Map<string, Promise<void>>();
  private readonly diskCachePath: string | undefined;
  private readonly env: NodeJS.ProcessEnv;
  private readonly now: () => number;
  private diskLoaded = false;

  constructor(options: {
    readonly diskCachePath?: string | undefined;
    readonly env?: NodeJS.ProcessEnv | undefined;
    readonly now: () => number;
  }) {
    this.diskCachePath = options.diskCachePath;
    this.env = options.env ?? {};
    this.now = options.now;
  }

  private loadDisk() {
    if (this.diskLoaded || !this.diskCachePath) return;
    this.diskLoaded = true;
    const json = readJson(this.diskCachePath);
    if (!json) return;
    for (const [key, raw] of Object.entries(json)) {
      const entry = obj(raw);
      if (typeof entry.at !== "number" || !Array.isArray(entry.models)) continue;
      this.cache.set(key, {
        at: entry.at,
        models: dedupeModels(entry.models as HerdrAgentModel[]),
        defaultModel: typeof entry.defaultModel === "string" ? entry.defaultModel : null,
        defaultEffort: asEffort(entry.defaultEffort) ?? null,
      });
    }
  }

  private saveDisk() {
    if (!this.diskCachePath) return;
    try {
      const data: Record<string, DiskCacheEntry> = {};
      for (const [key, value] of this.cache) data[key] = value;
      NodeFS.mkdirSync(NodePath.dirname(this.diskCachePath), { recursive: true, mode: 0o700 });
      const tmp = this.diskCachePath + ".tmp";
      NodeFS.writeFileSync(tmp, JSON.stringify(data), { mode: 0o600 });
      NodeFS.renameSync(tmp, this.diskCachePath);
    } catch {
      // Cache persistence is best-effort.
    }
  }

  private refreshSlow(agent: HerdrAgent, program: string, key: string) {
    if (this.inFlight.has(key)) return;
    const spec: {
      args: string[];
      parse: (stdout: string) => HerdrAgentModel[];
      timeout: number;
    } | null =
      agent === "agy"
        ? { args: ["models"], parse: parseAgyModelsOutput, timeout: 30_000 }
        : agent === "opencode"
          ? { args: ["models"], parse: parseOpencodeModelsOutput, timeout: 15_000 }
          : agent === "pi"
            ? { args: ["--list-models"], parse: parsePiModelsOutput, timeout: 15_000 }
            : agent === "omp"
              ? { args: ["models", "--json"], parse: parseOmpModelsOutput, timeout: 15_000 }
              : null;
    if (!spec) return;
    const promise = execFile(program, spec.args, {
      env: cleanCliEnv(this.env),
      timeout: spec.timeout,
      maxBuffer: 2 * 1024 * 1024,
      windowsHide: true,
    })
      .then(({ stdout }) => {
        const models = spec.parse(stdout);
        if (models.length) {
          this.cache.set(key, {
            at: this.now(),
            models,
            defaultModel: models[0]?.id ?? null,
            defaultEffort: null,
          });
          this.saveDisk();
        }
      })
      .catch(() => {
        // Keep stale cached models on probe failure.
      })
      .finally(() => {
        this.inFlight.delete(key);
      });
    this.inFlight.set(key, promise);
  }

  getAgentCatalog(
    agent: HerdrAgent,
    spec: {
      readonly program: string;
      readonly sessionHome?: string | undefined;
      readonly model?: string | null;
    },
    providers?: readonly ServerProvider[],
    now = this.now(),
  ): AgentCatalogResult {
    this.loadDisk();
    const efforts = AGENT_EFFORTS[agent];
    const supportsPermissionMode = AGENT_PERMISSION_SUPPORT[agent];
    const fromProvider = extractFromProvider(agent, providers);
    const cacheKey = `${agent}:${spec.program}:${spec.sessionHome ?? ""}`;
    const cached = this.cache.get(cacheKey);
    const ttl =
      agent === "agy" || agent === "opencode" || agent === "pi" || agent === "omp"
        ? SLOW_TTL_MS
        : FAST_TTL_MS;

    if (agent === "claude" && spec.sessionHome) {
      if (!cached || now - cached.at > FAST_TTL_MS) {
        const parsed = parseClaudeSettingsModels(
          readJson(NodePath.join(spec.sessionHome, "settings.json")),
        );
        this.cache.set(cacheKey, { at: now, ...parsed });
      }
      const local = this.cache.get(cacheKey);
      const models = dedupeModels([...(fromProvider?.models ?? []), ...(local?.models ?? [])]);
      return {
        defaultModel:
          spec.model ?? fromProvider?.defaultModel ?? local?.defaultModel ?? models[0]?.id ?? null,
        defaultEffort: fromProvider?.defaultEffort ?? local?.defaultEffort ?? null,
        efforts,
        supportsPermissionMode,
        models,
      };
    }

    if (agent === "codex" && spec.sessionHome) {
      if (!cached || now - cached.at > FAST_TTL_MS) {
        const parsed = parseCodexCatalog(
          readJson(NodePath.join(spec.sessionHome, "models_cache.json")),
          readText(NodePath.join(spec.sessionHome, "config.toml")),
        );
        this.cache.set(cacheKey, { at: now, ...parsed });
      }
      const local = this.cache.get(cacheKey);
      const models = dedupeModels([...(fromProvider?.models ?? []), ...(local?.models ?? [])]);
      return {
        defaultModel:
          spec.model ?? fromProvider?.defaultModel ?? local?.defaultModel ?? models[0]?.id ?? null,
        defaultEffort: fromProvider?.defaultEffort ?? local?.defaultEffort ?? null,
        efforts,
        supportsPermissionMode,
        models,
      };
    }

    if (agent === "grok" && spec.sessionHome) {
      if (!cached || now - cached.at > FAST_TTL_MS) {
        const parsed = parseGrokCatalog(
          readJson(NodePath.join(spec.sessionHome, "models_cache.json")),
          readText(NodePath.join(spec.sessionHome, "config.toml")),
        );
        this.cache.set(cacheKey, { at: now, ...parsed });
      }
      const local = this.cache.get(cacheKey);
      const models = dedupeModels([...(fromProvider?.models ?? []), ...(local?.models ?? [])]);
      return {
        defaultModel:
          spec.model ?? fromProvider?.defaultModel ?? local?.defaultModel ?? models[0]?.id ?? null,
        defaultEffort: fromProvider?.defaultEffort ?? local?.defaultEffort ?? null,
        efforts,
        supportsPermissionMode,
        models,
      };
    }

    if (agent === "agy" || agent === "opencode" || agent === "pi" || agent === "omp") {
      if (!cached || now - cached.at > ttl) {
        this.refreshSlow(agent, spec.program, cacheKey);
      }
      const models = dedupeModels([...(fromProvider?.models ?? []), ...(cached?.models ?? [])]);
      return {
        defaultModel:
          spec.model ?? fromProvider?.defaultModel ?? cached?.defaultModel ?? models[0]?.id ?? null,
        defaultEffort: fromProvider?.defaultEffort ?? cached?.defaultEffort ?? null,
        efforts,
        supportsPermissionMode,
        models,
      };
    }

    return {
      defaultModel: spec.model ?? fromProvider?.defaultModel ?? null,
      defaultEffort: fromProvider?.defaultEffort ?? null,
      efforts,
      supportsPermissionMode,
      models: fromProvider?.models ?? [],
    };
  }

  warm(
    agents: ReadonlyArray<{
      readonly agent: HerdrAgent;
      readonly program: string;
      readonly sessionHome?: string | undefined;
      readonly model?: string | null;
    }>,
    providers?: readonly ServerProvider[],
  ) {
    for (const agent of agents) {
      this.getAgentCatalog(agent.agent, agent, providers);
    }
  }
}
