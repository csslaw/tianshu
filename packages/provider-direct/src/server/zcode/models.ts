const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export interface ZcodeBuiltinTable {
  readonly path: string;
  readonly revision: number;
  /** `builtinModelIds` of each `account:*` plan, in ZCode's order. */
  readonly accountModels: ReadonlyMap<string, ReadonlyArray<string>>;
}

export function parseZcodeBuiltinTable(text: string): Omit<ZcodeBuiltinTable, "path"> | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!isRecord(parsed) || typeof parsed.revision !== "number" || !isRecord(parsed.config)) {
    return undefined;
  }
  const providerRules = isRecord(parsed.config.providerConfigRules)
    ? parsed.config.providerConfigRules.providerRules
    : undefined;
  if (!Array.isArray(providerRules)) return undefined;
  const accountModels = new Map<string, ReadonlyArray<string>>();
  for (const rule of providerRules) {
    if (!isRecord(rule) || typeof rule.providerId !== "string") continue;
    if (!rule.providerId.startsWith("account:") || !isRecord(rule.config)) continue;
    const ids = rule.config.builtinModelIds;
    if (!Array.isArray(ids)) continue;
    accountModels.set(
      rule.providerId,
      ids.filter((id): id is string => typeof id === "string" && id.length > 0),
    );
  }
  return { revision: parsed.revision, accountModels };
}

export function parseBundleVersion(plist: string): string | undefined {
  return /<key>CFBundleShortVersionString<\/key>\s*<string>([^<]+)<\/string>/
    .exec(plist)?.[1]
    ?.trim();
}

/** ZCode's platform key: `darwin-aarch64`, `darwin-x86_64`, … */
export function zcodePlatformKey(platform: string, arch: string): string {
  return `${platform}-${arch === "arm64" ? "aarch64" : arch === "x64" ? "x86_64" : arch}`;
}

/** Account plans as the bridge names them (`builtin:<family>-coding-plan` / `-start-plan`). */
const ACCOUNT_PLAN = /^account:([a-z0-9]+)-(start-plan|(?:individual-|team-)?coding-plan)$/;

/** Models per bridge provider id, individual plans before team plans. */
export function zcodePlanModels(
  table: Pick<ZcodeBuiltinTable, "accountModels">,
): ReadonlyMap<string, ReadonlyArray<string>> {
  const entries = [...table.accountModels].toSorted(
    ([a], [b]) => Number(a.includes("-team-")) - Number(b.includes("-team-")),
  );
  const out = new Map<string, Array<string>>();
  for (const [accountId, models] of entries) {
    const match = ACCOUNT_PLAN.exec(accountId);
    if (!match) continue;
    const bridgeId = `builtin:${match[1]}-${match[2] === "start-plan" ? "start-plan" : "coding-plan"}`;
    const list = out.get(bridgeId) ?? [];
    for (const model of models) if (!list.includes(model)) list.push(model);
    out.set(bridgeId, list);
  }
  return out;
}

/** The bridge names an account plan by its legacy config id (`account-provider.ts`). */
export function zcodeConfigProviderId(providerId: string): string {
  const match = ACCOUNT_PLAN.exec(providerId);
  if (!match) return providerId;
  return `builtin:${match[1]}-${match[2] === "start-plan" ? "start-plan" : "coding-plan"}`;
}

export interface ZcodeModelPreferences {
  /** ZCode's own default, as the bridge's `provider\model` slug. */
  readonly defaultSlug: string | undefined;
  readonly defaultLevel: string | undefined;
  readonly levels: ReadonlyMap<string, ReadonlyArray<string>>;
}

/** The default model and per-model reasoning levels from ZCode's `v2/provider_config.json`. */
export function parseZcodeModelPreferences(text: string): ZcodeModelPreferences {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { defaultSlug: undefined, defaultLevel: undefined, levels: new Map() };
  }
  const config = isRecord(parsed) && isRecord(parsed.config) ? parsed.config : {};
  const selection = isRecord(config.defaultModelSelection) ? config.defaultModelSelection : {};
  const providerId = typeof selection.providerId === "string" ? selection.providerId : undefined;
  const modelId = typeof selection.modelId === "string" ? selection.modelId : undefined;
  const options = isRecord(selection.options) ? selection.options : {};
  const rules = isRecord(config.modelConfigRules) ? config.modelConfigRules : {};
  const levels = new Map<string, ReadonlyArray<string>>();
  for (const rule of [
    ...(Array.isArray(rules.providerModelRules) ? rules.providerModelRules : []),
    ...(Array.isArray(rules.manualProviderModelRules) ? rules.manualProviderModelRules : []),
  ]) {
    if (!isRecord(rule) || typeof rule.providerId !== "string" || typeof rule.modelId !== "string")
      continue;
    const specs =
      isRecord(rule.config) && isRecord(rule.config.optionSpecs) ? rule.config.optionSpecs : {};
    const reasoning = isRecord(specs.reasoningLevel) ? specs.reasoningLevel : {};
    const values = Array.isArray(reasoning.values)
      ? reasoning.values.filter((value): value is string => typeof value === "string")
      : [];
    if (values.length)
      levels.set(`${zcodeConfigProviderId(rule.providerId)}\\${rule.modelId}`, values);
  }
  return {
    defaultSlug:
      providerId && modelId ? `${zcodeConfigProviderId(providerId)}\\${modelId}` : undefined,
    defaultLevel: typeof options.reasoningLevel === "string" ? options.reasoningLevel : undefined,
    levels,
  };
}
