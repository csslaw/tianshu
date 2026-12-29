import type { ServerProviderUsageLimits, ServerProviderUsageWindow } from "@t3tools/contracts";
import {
  clampPercent,
  makeUnavailableUsageLimits,
  makeUsageLimits,
} from "@t3tools/provider-core/server/usageLimits";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import { HttpClient, HttpClientRequest } from "effect/http";

const HOUR = 60;
const DAY = 24 * HOUR;
const WEEK = 7 * DAY;
const MONTH = 30 * DAY;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const numberOf = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined;
const stringOf = (value: unknown) =>
  typeof value === "string" && value.trim() ? value.trim() : undefined;

function kindFor(mins: number): ServerProviderUsageWindow["kind"] {
  if (mins <= DAY) return "session";
  if (mins <= WEEK) return "weekly";
  return mins <= 31 * DAY ? "monthly" : "other";
}

function durationLabel(mins: number): string {
  if (mins < DAY && mins % HOUR === 0) return `${mins / HOUR} hours`;
  const kind = kindFor(mins);
  return kind === "session" ? "Session" : kind === "weekly" ? "Weekly" : "Monthly";
}

const isoFromMillis = (millis: number | undefined) =>
  millis === undefined
    ? undefined
    : Option.getOrUndefined(Option.map(DateTime.make(millis), DateTime.formatIso));

const nowIso = Effect.map(DateTime.now, DateTime.formatIso);

// Units the monitor API reports: 3 = hours, 5 = months, 6 = weeks.
const ZCODE_UNIT_MINS: Readonly<Record<number, number>> = { 3: HOUR, 5: MONTH, 6: WEEK };

function zcodeWindowMins(unit: number | undefined, count: number | undefined) {
  const base = unit === undefined ? undefined : ZCODE_UNIT_MINS[unit];
  if (base !== undefined && count !== undefined && count > 0) return base * count;
  // Older replies carried only the count: 5 is the five-hour window, 7 the week.
  return count === 5 ? 5 * HOUR : count === 7 ? WEEK : undefined;
}

/** `data` of `GET /api/monitor/usage/quota/limit` as quota windows. */
export function zcodeQuotaWindows(data: unknown): ReadonlyArray<ServerProviderUsageWindow> {
  const limits = isRecord(data) && Array.isArray(data.limits) ? data.limits : [];
  return limits.flatMap((limit): Array<ServerProviderUsageWindow> => {
    if (!isRecord(limit)) return [];
    const mins = zcodeWindowMins(numberOf(limit.unit), numberOf(limit.number));
    const total = numberOf(limit.usage);
    const current = numberOf(limit.currentValue);
    const used =
      numberOf(limit.percentage) ??
      (total !== undefined && total > 0 && current !== undefined
        ? (current / total) * 100
        : undefined);
    if (mins === undefined || used === undefined) return [];
    const mcp = limit.type === "TIME_LIMIT" || limit.type === "MCP_LIMIT";
    const resetsAt = isoFromMillis(numberOf(limit.nextResetTime));
    return [
      {
        id: `${mcp ? "mcp" : "tokens"}-${mins}`,
        kind: kindFor(mins),
        label: mcp ? `MCP ${durationLabel(mins)}` : durationLabel(mins),
        usedPercent: clampPercent(used),
        windowDurationMins: mins,
        source: "official",
        ...(resetsAt ? { resetsAt } : {}),
      },
    ];
  });
}

const CODING_PLAN_ID = /^builtin:(zai|bigmodel)-coding-plan$/;

/** The Coding Plan key in ZCode's `v2/config.json`, as read by the app. */
export function zcodeCodingPlan(text: string): { apiKey: string; host: string } | undefined {
  let config: unknown;
  try {
    config = JSON.parse(text);
  } catch {
    return undefined;
  }
  const providers = isRecord(config) && isRecord(config.provider) ? config.provider : {};
  for (const [id, provider] of Object.entries(providers)) {
    const family = CODING_PLAN_ID.exec(id)?.[1];
    if (!family || !isRecord(provider) || provider.enabled !== true) continue;
    const options = isRecord(provider.options) ? provider.options : {};
    const apiKey = stringOf(options.apiKey);
    if (!apiKey) continue;
    const baseUrl = stringOf(options.baseURL) ?? "";
    const zai = family === "zai" || baseUrl.includes("api.z.ai");
    return { apiKey, host: zai ? "https://api.z.ai" : "https://open.bigmodel.cn" };
  }
  return undefined;
}

export const readZcodePlanUsage = Effect.fn("ZCode.planUsage")(function* (
  zcodeHome: string | undefined,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = zcodeHome?.trim() || path.join(yield* HostProcess.HomeDirectory, ".zcode");
  const plan = zcodeCodingPlan(
    yield* fileSystem.readFileString(path.join(home, "v2", "config.json")),
  );
  const checkedAt = yield* nowIso;
  if (!plan) {
    return {
      usageLimits: makeUnavailableUsageLimits({
        checkedAt,
        reason: "unsupported",
        message: "ZCode has no Coding Plan signed in.",
      }),
    } satisfies { usageLimits: ServerProviderUsageLimits; planLabel?: string };
  }
  const client = (yield* HttpClient.HttpClient).pipe(HttpClient.filterStatusOk);
  const response = yield* client.execute(
    HttpClientRequest.get(`${plan.host}/api/monitor/usage/quota/limit`).pipe(
      HttpClientRequest.setHeaders({
        Accept: "application/json",
        Authorization: `Bearer ${plan.apiKey}`,
      }),
    ),
  );
  const body = yield* response.json;
  const data = isRecord(body) ? body.data : undefined;
  const windows = zcodeQuotaWindows(data);
  const level = isRecord(data) ? stringOf(data.level) : undefined;
  return {
    usageLimits: windows.length
      ? makeUsageLimits({ checkedAt, windows })
      : makeUnavailableUsageLimits({
          checkedAt,
          reason: "probeFailed",
          message: "ZCode returned no quota windows.",
        }),
    planLabel: level ? `Coding Plan ${level[0]!.toUpperCase()}${level.slice(1)}` : "Coding Plan",
  } satisfies { usageLimits: ServerProviderUsageLimits; planLabel?: string };
});
