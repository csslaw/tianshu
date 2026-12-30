import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { CollabRoom, EnvironmentId, ScopedProjectRef } from "@t3tools/contracts";
import { inboxReason, inboxReasons } from "../workbenchInbox";

const isReservedContainerThreadId = (id: string) =>
  id.startsWith("thread:room:") || id.startsWith("thread:wf:") || id.startsWith("thread:swarm:");

// A deleted room deliberately leaves its conversations behind. Consult membership,
// including attached sessions without the reserved prefix, as soon as it is available.
export function conversationRows(
  shells: readonly EnvironmentThreadShell[],
  rooms: readonly CollabRoom[] | null,
  environmentId: EnvironmentId | null,
  project: ScopedProjectRef | null,
) {
  const memberIds = new Set((rooms ?? []).flatMap((room) => room.members.map((m) => m.threadId)));
  const envById = new Map(
    shells
      .filter((t) => environmentId === null || t.environmentId === environmentId)
      .map((t) => [t.id, t]),
  );
  const hasHiddenRoomAncestor = (thread: EnvironmentThreadShell): boolean => {
    if (thread.lineage.relationshipToParent !== "subagent" && thread.lineage.sideChat !== true) {
      return false;
    }
    const visited = new Set<string>([thread.id]);
    let cursor: EnvironmentThreadShell | undefined = thread;
    while (cursor !== undefined) {
      if (cursor.lineage.relationshipToParent !== "subagent" && cursor.lineage.sideChat !== true) {
        return false;
      }
      const parentId = cursor.lineage.parentThreadId;
      if (parentId !== null) {
        if (memberIds.has(parentId) || isReservedContainerThreadId(parentId)) return true;
        if (visited.has(parentId)) return false;
        visited.add(parentId);
        const parent = envById.get(parentId);
        if (parent !== undefined) {
          cursor = parent;
          continue;
        }
      }
      return (
        memberIds.has(cursor.lineage.rootThreadId) ||
        isReservedContainerThreadId(cursor.lineage.rootThreadId)
      );
    }
    return false;
  };
  const threads = shells.filter((thread) => {
    if (environmentId !== null && thread.environmentId !== environmentId) return true;
    if (rooms === null ? thread.id.startsWith("thread:room:") : memberIds.has(thread.id)) {
      return false;
    }
    return !hasHiddenRoomAncestor(thread);
  });
  const roomRows: Array<{ room: CollabRoom; status: string; updatedAt: string }> = [];
  if (!rooms || !project || environmentId !== project.environmentId) return { threads, roomRows };
  const byId = new Map(
    shells
      .filter(
        (t) =>
          t.environmentId === environmentId &&
          t.projectId === project.projectId &&
          !t.archivedAt &&
          !t.deletedAt,
      )
      .map((t) => [t.id, t]),
  );
  for (const room of rooms) {
    if (room.archivedAt || room.projectId !== project.projectId) continue;
    const members = room.members.flatMap((m) => byId.get(m.threadId) ?? []);
    if (!members.length) continue;
    const reasons = members.map((thread) => inboxReason(thread));
    const status = reasons.includes(inboxReasons.approval)
      ? inboxReasons.approval
      : reasons.includes(inboxReasons.input)
        ? inboxReasons.input
        : room.status === "running"
          ? "In progress"
          : room.messages.at(-1)?.note?.code === "hop_limit"
            ? inboxReasons.input
            : reasons.includes(inboxReasons.failed)
              ? inboxReasons.failed
              : reasons.includes(inboxReasons.results)
                ? inboxReasons.results
                : null;
    if (!status) continue;
    const updatedAt = members.reduce(
      (latest, t) => (t.updatedAt > latest ? t.updatedAt : latest),
      room.updatedAt,
    );
    roomRows.push({ room, status, updatedAt });
  }
  return { threads, roomRows };
}
