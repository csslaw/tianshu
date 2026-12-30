import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import type { SidebarThreadSummary } from "./types";
import type { SidebarProjectSnapshot } from "./sidebarProjectGrouping";
import type { ThreadPlacements } from "./sidebarThreadPlacement";
import { groupSidebarByProvider } from "./sidebarProviderGrouping";

type SubtaskThread = Pick<
  SidebarThreadSummary,
  "id" | "environmentId" | "lineage" | "archivedAt" | "deletedAt"
>;
type OrchestrationFilterThread = Pick<SidebarThreadSummary, "id" | "environmentId" | "lineage"> &
  Partial<Pick<SidebarThreadSummary, "delegatedFrom">>;

export interface SidebarOrchestrationFilter {
  readonly roomThreadKeys: ReadonlySet<string>;
  readonly workflowThreadKeys?: ReadonlySet<string>;
  readonly swarmThreadKeys?: ReadonlySet<string>;
  /** Side chats live inside their parent's drawer, never in top-level sidebar lists. Defaults to true. */
  readonly hideSideChats?: boolean;
}

const isAlwaysHiddenThreadId = (id: string) =>
  id.startsWith("thread:wf:") || id.startsWith("thread:swarm:");

const isReservedContainerThreadId = (id: string) =>
  id.startsWith("thread:room:") || isAlwaysHiddenThreadId(id);

export const subtaskThreadKey = (thread: Pick<SubtaskThread, "id" | "environmentId">) =>
  scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));

export function filterSidebarOrchestrationThreads<T extends OrchestrationFilterThread>(
  threads: readonly T[],
  filter: SidebarOrchestrationFilter,
): T[] {
  const byKey = new Map(threads.map((thread) => [subtaskThreadKey(thread), thread]));
  const hideSideChats = filter.hideSideChats ?? true;
  const isDirectHidden = (environmentId: EnvironmentId, threadId: ThreadId) => {
    if (isAlwaysHiddenThreadId(threadId)) return true;
    const key = scopedThreadKey(scopeThreadRef(environmentId, threadId));
    return (
      filter.roomThreadKeys.has(key) ||
      filter.workflowThreadKeys?.has(key) === true ||
      filter.swarmThreadKeys?.has(key) === true
    );
  };
  const isHiddenAncestor = (environmentId: EnvironmentId, threadId: ThreadId) =>
    isReservedContainerThreadId(threadId) || isDirectHidden(environmentId, threadId);

  const isHidden = (thread: T): boolean => {
    if (isDirectHidden(thread.environmentId, thread.id)) return true;
    if (hideSideChats && thread.lineage.sideChat === true) return true;
    const visited = new Set<string>([subtaskThreadKey(thread)]);
    let cursor: OrchestrationFilterThread | undefined = thread;
    while (cursor !== undefined) {
      // MCP-launched threads can carry `delegatedFrom: null` at runtime.
      if (cursor.delegatedFrom != null) {
        const delEnv = cursor.delegatedFrom.environmentId;
        const delId = cursor.delegatedFrom.threadId;
        if (isHiddenAncestor(delEnv, delId)) return true;
        const delKey = scopedThreadKey(scopeThreadRef(delEnv, delId));
        if (!visited.has(delKey)) {
          visited.add(delKey);
          const delParent = byKey.get(delKey);
          if (delParent !== undefined) {
            if (isDirectHidden(delParent.environmentId, delParent.id)) return true;
            if (
              delParent.lineage.relationshipToParent === "subagent" ||
              delParent.lineage.sideChat === true ||
              delParent.delegatedFrom != null
            ) {
              cursor = delParent;
              continue;
            }
          }
        }
      }
      // Never walk through an explicit user fork into a room member.
      if (cursor.lineage.relationshipToParent !== "subagent" && cursor.lineage.sideChat !== true) {
        break;
      }
      const parentId = cursor.lineage.parentThreadId;
      if (parentId !== null) {
        if (isHiddenAncestor(cursor.environmentId, parentId)) return true;
        const parentKey = scopedThreadKey(scopeThreadRef(cursor.environmentId, parentId));
        if (visited.has(parentKey)) break;
        visited.add(parentKey);
        const parent = byKey.get(parentKey);
        if (parent !== undefined) {
          cursor = parent;
          continue;
        }
      }
      if (isHiddenAncestor(cursor.environmentId, cursor.lineage.rootThreadId)) return true;
      break;
    }
    return false;
  };

  return threads.filter((thread) => !isHidden(thread));
}
export function buildSubtaskTree<T extends SubtaskThread>(threads: readonly T[]) {
  const byKey = new Map(threads.filter((t) => !t.deletedAt).map((t) => [subtaskThreadKey(t), t]));
  const parentByKey = new Map<string, T>();
  // A corrupt/self/cyclic lineage must never hide a conversation.
  for (const thread of byKey.values()) {
    if (thread.lineage.relationshipToParent !== "subagent" || !thread.lineage.parentThreadId)
      continue;
    const seen = new Set([subtaskThreadKey(thread)]);
    let cursor: T | undefined = thread;
    let valid = true;
    while (cursor?.lineage.relationshipToParent === "subagent" && cursor.lineage.parentThreadId) {
      const key = scopedThreadKey(
        scopeThreadRef(cursor.environmentId, cursor.lineage.parentThreadId),
      );
      if (seen.has(key)) {
        valid = false;
        break;
      }
      seen.add(key);
      cursor = byKey.get(key);
    }
    const parent = byKey.get(
      scopedThreadKey(scopeThreadRef(thread.environmentId, thread.lineage.parentThreadId)),
    );
    if (valid && parent) parentByKey.set(subtaskThreadKey(thread), parent);
  }
  const children = new Map<string, T[]>();
  for (const thread of byKey.values()) {
    const parent = parentByKey.get(subtaskThreadKey(thread));
    if (parent) {
      const key = subtaskThreadKey(parent);
      const list = children.get(key) ?? [];
      list.push(thread);
      children.set(key, list);
    }
  }
  const rootFor = (thread: T): T => {
    let root = thread;
    while (parentByKey.has(subtaskThreadKey(root))) root = parentByKey.get(subtaskThreadKey(root))!;
    return root;
  };
  const needed = new Set<string>();
  for (const thread of byKey.values())
    if (!thread.archivedAt) {
      let cursor: T | undefined = thread;
      while (cursor) {
        needed.add(subtaskThreadKey(cursor));
        cursor = parentByKey.get(subtaskThreadKey(cursor));
      }
    }
  const roots = [...byKey.values()].filter(
    (t) => !parentByKey.has(subtaskThreadKey(t)) && needed.has(subtaskThreadKey(t)),
  );
  const descendants = (parent: Pick<SubtaskThread, "id" | "environmentId">, archived: boolean) => {
    const result: T[] = [];
    const visit = (key: string) => {
      for (const child of children.get(key) ?? []) {
        if (Boolean(child.archivedAt) === archived) result.push(child);
        visit(subtaskThreadKey(child));
      }
    };
    visit(subtaskThreadKey(parent));
    return result;
  };
  return { byKey, parentByKey, children, roots, needed, rootFor, descendants };
}
export function subtaskDescendants<T extends SubtaskThread>(
  threads: readonly T[],
  parent: Pick<SubtaskThread, "id" | "environmentId">,
  archived: boolean,
): T[] {
  return buildSubtaskTree(threads).descendants(parent, archived);
}
/** Calls each existing mutation sequentially; failures do not skip the remaining children. */
export async function mutateSubtasks<T, R>(
  threads: readonly T[],
  mutate: (thread: T) => Promise<R>,
  failed: (result: R) => boolean,
) {
  const failures: { thread: T; result: R | unknown }[] = [];
  for (const thread of threads) {
    try {
      const result = await mutate(thread);
      if (failed(result)) failures.push({ thread, result });
    } catch (result) {
      failures.push({ thread, result });
    }
  }
  return failures;
}
export function groupSidebarWithSubtasks(
  projects: readonly SidebarProjectSnapshot[],
  threads: readonly SidebarThreadSummary[],
  configs: Parameters<typeof groupSidebarByProvider>[2],
  placements: ThreadPlacements,
  legacy?: Parameters<typeof groupSidebarByProvider>[4],
) {
  const tree = buildSubtaskTree(threads);
  return groupSidebarByProvider(projects, tree.roots, configs, placements, legacy).map(
    (project) => {
      const keys = new Set(project.providerThreadKeys);
      for (const thread of threads)
        if (
          !thread.archivedAt &&
          !thread.deletedAt &&
          keys.has(subtaskThreadKey(tree.rootFor(thread)))
        )
          keys.add(subtaskThreadKey(thread));
      return { ...project, providerThreadKeys: keys };
    },
  );
}
