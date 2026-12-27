import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { CollabRoom, EnvironmentId, ScopedProjectRef } from "@t3tools/contracts";
import { inboxReason, inboxReasons } from "../workbenchInbox";

// A deleted room deliberately leaves its conversations behind. Consult membership,
// including attached sessions without the reserved prefix, as soon as it is available.
export function conversationRows(
  shells: readonly EnvironmentThreadShell[],
  rooms: readonly CollabRoom[] | null,
  environmentId: EnvironmentId | null,
  project: ScopedProjectRef | null,
) {
  const memberIds = new Set((rooms ?? []).flatMap((room) => room.members.map((m) => m.threadId)));
  const threads = shells.filter((thread) => {
    if (environmentId !== null && thread.environmentId !== environmentId) return true;
    return rooms === null ? !thread.id.startsWith("thread:room:") : !memberIds.has(thread.id);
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
