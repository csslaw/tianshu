// @effect-diagnostics nodeBuiltinImport:off -- Resolve the desktop engine, its model tables and user preferences in the local profile.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeCrypto from "node:crypto";
import * as DateTime from "effect/DateTime";
import type { DirectModel } from "../client.ts";
import { DirectError, fields, rows, string, strings, type Fields } from "../value.ts";
import {
  parseBundleVersion,
  parseZcodeModelPreferences,
  parseZcodeBuiltinTable,
  zcodeConfigProviderId,
  zcodePlatformKey,
} from "./models.ts";

export interface AppOptions {
  home: string;
  tablesDir?: string;
  platform: NodeJS.Platform;
  arch: NodeJS.Architecture;
  env: NodeJS.ProcessEnv;
  config: { binaryPath: string };
}

export async function readObject(path: string) {
  const data = await NodeFSP.readFile(path, "utf8").catch(() => "");
  if (!data) return {};
  try {
    return fields(JSON.parse(data));
  } catch {
    return {};
  }
}

const millis = () => DateTime.toEpochMillis(DateTime.nowUnsafe());

function registryModel(modelId: string, value: unknown) {
  const m = fields(value);
  const limit = fields(m.limit);
  const thought = fields(m.reasoning);
  const variants = strings(thought.variants);
  return {
    modelId,
    label: string(m.name) ?? modelId,
    ...(typeof limit.context === "number" ? { contextWindow: limit.context } : {}),
    ...(typeof limit.output === "number" ? { maxOutputTokens: limit.output } : {}),
    ...(thought.enabled && variants.length
      ? {
          reasoning: {
            enabled: true,
            levels: variants.map((value) => ({ value, label: value })),
            defaultLevel: string(thought.defaultVariant),
          },
        }
      : {}),
  };
}
function accountConfig(
  table:
    | { file: string; revision: number; accountModels: ReadonlyMap<string, readonly string[]> }
    | undefined,
  settings: Fields,
  config: Fields,
) {
  const authorized = new Map<string, string>();
  const plans = new Map<string, readonly string[]>();
  const providers: Fields = {};
  const states: Fields = {};
  if (table)
    for (const [id, models] of table.accountModels) {
      const match = /^account:(bigmodel|zai)-individual-coding-plan$/u.exec(id);
      if (!match) continue;
      const family = match[1]!;
      const legacy = zcodeConfigProviderId(id);
      const provider = fields(fields(config.provider)[legacy]);
      const selected = string(
        fields(fields(settings.providerFamilyConnectionSelections)[family]).kind,
      );
      const key = string(fields(provider.options).apiKey);
      if (!key || provider.enabled !== true || (selected && selected !== "individual-coding-plan"))
        continue;
      authorized.set(id, key);
      plans.set(legacy, models);
      providers[id] = {
        builtinModelIds: models,
        access: { type: "zhipu-account", entitled: true },
      };
      states[id] = { availability: "available", current: true, entitled: true };
    }
  const snapshot =
    table && authorized.size
      ? {
          revision: "account:desktop:" + millis(),
          basedOnZCodeBuiltinRevision:
            "zcode-builtin:" +
            table.revision +
            ":" +
            NodeCrypto.createHash("sha256").update(NodePath.resolve(table.file)).digest("hex"),
          providers,
          states,
        }
      : undefined;
  return {
    plans,
    snapshot,
    auth: (params: Fields) => {
      const id = string(fields(params.modelSelection).providerId) ?? string(params.providerId);
      const key = id ? authorized.get(id) : undefined;
      return key ? { headersApplied: true, requestAuth: { apiKey: key } } : undefined;
    },
  };
}

export function profile(options: AppOptions) {
  const { home, env } = options;
  const root = env.ZCODE_DATA_BASE_DIR
    ? NodePath.join(env.ZCODE_DATA_BASE_DIR, ".zcode")
    : (env.ZCODE_HOME ?? NodePath.join(home, ".zcode"));
  const engine =
    options.config.binaryPath.trim() ||
    env.ZCODE_BIN ||
    (options.platform === "darwin"
      ? "/Applications/ZCode.app/Contents/Resources/glm/zcode.cjs"
      : options.platform === "win32"
        ? NodePath.join(
            env.LOCALAPPDATA ?? home,
            "Programs",
            "ZCode",
            "resources",
            "glm",
            "zcode.cjs",
          )
        : "zcode");
  return { engine, root, v2: NodePath.join(root, "v2") };
}

export async function resolveZcode(options: AppOptions) {
  const { engine, root, v2 } = profile(options);
  if (NodePath.isAbsolute(engine))
    await NodeFSP.access(engine).catch(() => {
      throw new DirectError({ reason: "offline" });
    });
  const res = NodePath.dirname(NodePath.dirname(engine));
  const version =
    options.env.ZCODE_APP_VERSION ??
    parseBundleVersion(
      await NodeFSP.readFile(NodePath.join(res, "..", "Info.plist"), "utf8").catch(() => ""),
    );
  const sources = [
    options.env.ZCODE_BUILTIN_PROVIDER_CONFIG_FILE ??
      NodePath.join(res, "config", "provider", "zcode-builtin.json"),
  ];
  if (version && /^[\w.-]+$/u.test(version)) {
    if (options.tablesDir) sources.push(NodePath.join(options.tablesDir, version + ".json"));
    const cache = NodePath.join(
      v2,
      "runtime",
      "provider",
      zcodePlatformKey(options.platform, options.arch),
      version,
    );
    for (const entry of await NodeFSP.readdir(cache).catch(() => []))
      if (entry.startsWith("endpoint-"))
        sources.push(NodePath.join(cache, entry, "zcode-builtin.json"));
  }
  const tables = await Promise.all(
    sources.map(async (file) => {
      const table = parseZcodeBuiltinTable(await NodeFSP.readFile(file, "utf8").catch(() => ""));
      return table ? { ...table, file } : undefined;
    }),
  );
  const table = tables.filter((x) => x !== undefined).sort((a, b) => b.revision - a.revision)[0];
  const configFile =
    options.env.ZCODE_PERSONAL_PROVIDER_CONFIG_FILE ?? NodePath.join(v2, "provider_config.json");
  const [settings, config, personal] = await Promise.all([
    readObject(NodePath.join(v2, "setting.json")),
    readObject(NodePath.join(v2, "config.json")),
    readObject(configFile),
  ]);
  const prefs = parseZcodeModelPreferences(JSON.stringify(personal));
  const { plans, snapshot, auth } = accountConfig(table, settings, config);
  const models: DirectModel[] = [];
  const current = fields(personal.config);
  const available = new Map(
    rows(fields(current.providerConfigRules).providerRules).map((p) => [string(p.providerId), p]),
  );
  const defined = fields(config.provider);
  for (const id of new Set([...Object.keys(defined), ...available.keys()])) {
    if (!id) continue;
    const p = fields(defined[id]);
    const custom = available.get(id);
    const providerId = zcodeConfigProviderId(id);
    const enabled = custom
      ? custom.enabled !== false
      : p.enabled === true ||
        (p.enabled !== false && prefs.defaultSlug?.startsWith(providerId + "\\") === true);
    if (!enabled) continue;
    const entries = Object.entries(fields(p.models)).map(([id, m]) => registryModel(id, m));
    const configured = strings(fields(custom?.config).personalModelIds);
    const ids =
      plans.get(providerId) ?? (configured.length ? configured : entries.map((m) => m.modelId));
    for (const modelId of new Set(ids)) {
      const code = providerId + "\\" + modelId;
      const base = entries.find((m) => m.modelId === modelId);
      const efforts =
        prefs.levels.get(code) ??
        base?.reasoning?.levels.map((v) => v.value) ??
        (plans.has(providerId) ? ["low", "high", "max"] : []);
      const preferred = prefs.defaultSlug === code;
      const level = preferred ? prefs.defaultLevel : base?.reasoning?.defaultLevel;
      models.push({
        id: code,
        label: base?.label || modelId,
        isDefault: preferred,
        efforts,
        ...(level && efforts.includes(level) ? { defaultEffort: level } : {}),
        ...(base?.contextWindow ? { contextWindow: base.contextWindow } : {}),
      });
    }
  }
  const locale = string(settings.locale) ?? string(settings.uiLocale);
  const env: NodeJS.ProcessEnv = {
    ...options.env,
    ZCODE_HOME: root,
    ...(NodePath.basename(root) === ".zcode"
      ? { ZCODE_DATA_BASE_DIR: NodePath.dirname(root) }
      : {}),
    ...(version ? { ZCODE_APP_VERSION: version } : {}),
    ...(locale ? { ZCODE_CLIENT_LANGUAGE: locale } : {}),
    ...(table
      ? {
          ZCODE_BUILTIN_PROVIDER_CONFIG_FILE: table.file,
          ZCODE_PERSONAL_PROVIDER_CONFIG_FILE: configFile,
        }
      : {}),
  };
  return { engine, env, models, snapshot, auth, settings, version, root, v2 };
}

export async function sessionMap(options: AppOptions) {
  return readObject(NodePath.join(profile(options).v2, "acp-lazy-sessions.json"));
}
export async function sessionId(options: AppOptions, reference: string) {
  const mapped = fields((await sessionMap(options))[reference]);
  const id = string(mapped.zcodeSid) ?? reference;
  if (!/^[a-z0-9_-]{1,256}$/iu.test(id)) throw new DirectError({ reason: "missing" });
  return id;
}
export function preferences(settings: Fields) {
  const mode = string(settings.toolSearchMode);
  return {
    nativeSearchEnhancementsEnabled: settings.nativeSearchEnhancementsEnabled !== false,
    memoryEnabled: settings.memoryEnabled === true,
    toolSearchMode: mode && ["auto", "off", "local"].includes(mode) ? mode : "off",
    totalTokensReminderEnabled: settings.totalTokensReminderEnabled === true,
    agentAlwaysBackgroundEnabled: settings.agentAlwaysBackgroundEnabled !== false,
    askUserQuestionAutoResolutionEnabled: false,
  };
}
