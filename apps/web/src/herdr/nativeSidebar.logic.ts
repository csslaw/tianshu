import {
  ProjectId,
  type EnvironmentId,
  type HerdrAgent,
  type HerdrSnapshot,
  type HerdrTarget,
  type HerdrTerminal,
} from "@t3tools/contracts";
import { foldSearchQuery } from "@t3tools/shared/paletteSearch";
import { agentName } from "./herdrAgentMeta";
import { asTarget, groupChats, sessionKey } from "./nativeChat.logic";

export type NativeChatStatusKind = "needs-input" | "error" | "working" | "idle" | "archived";

export interface NativeChatRow {
  readonly key: string;
  readonly target: HerdrTarget;
  readonly terminal: HerdrTerminal;
  readonly agent: HerdrAgent;
  readonly title: string;
  readonly projectId: ProjectId | null;
  readonly projectLabel: string | null;
  readonly parentAddress: HerdrTarget["address"] | null;
  readonly statusKind: NativeChatStatusKind;
  readonly updatedAtMs: number;
  readonly updatedAtIso: string;
  readonly searchTerms: readonly string[];
}

export interface NativeChatProjectRef {
  readonly environmentId: EnvironmentId;
  readonly id: ProjectId;
  readonly title: string;
}

export function deriveNativeChatRows(input: {
  readonly snapshot: HerdrSnapshot;
  readonly titles: ReadonlyMap<string, string>;
  readonly projects: readonly NativeChatProjectRef[];
  readonly environmentId: EnvironmentId;
  readonly selectedAddress: string | null;
  readonly outputText: string | null;
}): NativeChatRow[] {
  const { snapshot, titles, projects, environmentId, selectedAddress, outputText } = input;
  const projectTitles = new Map<string, string>();
  for (const project of projects) {
    if (project.environmentId === environmentId) {
      projectTitles.set(project.id, project.title);
    }
  }
  const rows: NativeChatRow[] = [];
  for (const row of groupChats(snapshot.terminals)) {
    const native = row.native;
    if (!native) continue;
    const originTarget = native.origin ?? asTarget(snapshot.coreId, row);
    const key = sessionKey(originTarget);
    const liveKey = sessionKey(asTarget(snapshot.coreId, row));
    const projectId =
      native.projectId ??
      (snapshot.launch?.chatProjectId ? ProjectId.make(snapshot.launch.chatProjectId) : null);
    const projectLabel =
      (projectId ? projectTitles.get(projectId) : undefined) || row.workspace || null;
    const agentLabel = agentName(native.agent);
    const title =
      native.caption ?? titles.get(liveKey) ?? titles.get(key) ?? `${agentLabel} · ${row.address}`;
    const effectiveStatus =
      selectedAddress === row.address && row.status === "unknown" && outputText?.trim()
        ? "blocked"
        : row.status;
    const statusKind: NativeChatStatusKind =
      effectiveStatus === "blocked"
        ? "needs-input"
        : effectiveStatus === "error"
          ? "error"
          : effectiveStatus === "working"
            ? "working"
            : native.archived || effectiveStatus === "finished"
              ? "archived"
              : "idle";
    const updatedAtMs = Math.max(row.updatedAt, row.createdAt);
    const updatedAtIso = new Date(updatedAtMs).toISOString();
    const searchTerms = [
      title,
      projectLabel ?? "",
      row.workspace,
      native.agent,
      agentLabel,
      row.address,
      native.model ?? "",
    ].filter(Boolean);
    rows.push({
      key,
      target: originTarget,
      terminal: row,
      agent: native.agent,
      title,
      projectId,
      projectLabel,
      parentAddress: native.parent,
      statusKind,
      updatedAtMs,
      updatedAtIso,
      searchTerms,
    });
  }
  return rows;
}

export function nativeAttentionRows(rows: readonly NativeChatRow[]): NativeChatRow[] {
  return rows
    .filter((row) => row.statusKind === "needs-input" || row.statusKind === "error")
    .toSorted((left, right) => {
      if (left.statusKind !== right.statusKind) {
        return left.statusKind === "needs-input" ? -1 : 1;
      }
      return right.updatedAtMs - left.updatedAtMs;
    });
}

export function nativeWorkingRows(rows: readonly NativeChatRow[]): NativeChatRow[] {
  return rows
    .filter((row) => row.statusKind === "working")
    .toSorted((left, right) => right.updatedAtMs - left.updatedAtMs);
}

export function filterNativeChatRowsByQuery(
  rows: readonly NativeChatRow[],
  query: string,
): NativeChatRow[] {
  const folded = foldSearchQuery(query);
  if (!folded) return [...rows];
  const tokens = folded.split(/\s+/u).filter(Boolean);
  return rows.filter((row) => {
    const haystack = foldSearchQuery(row.searchTerms.join(" "));
    return tokens.every((token) => haystack.includes(token));
  });
}

export function filterNativeChatRowsByProject(
  rows: readonly NativeChatRow[],
  allowedScopedProjectKeys: ReadonlySet<string> | null,
  environmentId: EnvironmentId | null,
): NativeChatRow[] {
  if (allowedScopedProjectKeys === null) return [...rows];
  if (environmentId === null) return [];
  return rows.filter(
    (row) =>
      row.projectId !== null && allowedScopedProjectKeys.has(`${environmentId}:${row.projectId}`),
  );
}

export type MergedSidebarEntry<T> =
  | { readonly kind: "sdk"; readonly item: T }
  | { readonly kind: "native"; readonly item: NativeChatRow };

export function mergeChronologicalRows<T>(
  sdkItems: readonly T[],
  nativeItems: readonly NativeChatRow[],
  getSdkTimestampMs: (item: T) => number,
): MergedSidebarEntry<T>[] {
  if (nativeItems.length === 0) {
    return sdkItems.map((item) => ({ kind: "sdk", item }));
  }
  const families: Array<{ readonly timestamp: number; readonly rows: NativeChatRow[] }> = [];
  for (const row of nativeItems) {
    if (row.parentAddress !== null && families.length > 0) {
      const current = families[families.length - 1]!;
      current.rows.push(row);
    } else {
      families.push({ timestamp: row.updatedAtMs, rows: [row] });
    }
  }
  const rankedFamilies = families
    .map((family) => ({
      timestamp: Math.max(...family.rows.map((row) => row.updatedAtMs)),
      rows: family.rows,
    }))
    .toSorted((left, right) => right.timestamp - left.timestamp);

  const merged: MergedSidebarEntry<T>[] = [];
  let sdkIndex = 0;
  let familyIndex = 0;
  while (sdkIndex < sdkItems.length || familyIndex < rankedFamilies.length) {
    const sdk = sdkItems[sdkIndex];
    const family = rankedFamilies[familyIndex];
    if (sdk !== undefined && (!family || getSdkTimestampMs(sdk) >= family.timestamp)) {
      merged.push({ kind: "sdk", item: sdk });
      sdkIndex++;
    } else if (family) {
      for (const row of family.rows) {
        merged.push({ kind: "native", item: row });
      }
      familyIndex++;
    }
  }
  return merged;
}
