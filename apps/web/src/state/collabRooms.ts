import { createCollabRoomAtoms } from "@t3tools/client-runtime/state/collab-rooms";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { CollabRoom, EnvironmentId, ScopedProjectRef } from "@t3tools/contracts";
import { useQuietThreadShells, useVisibleThreadShells } from "./entities";
import { usePrimaryEnvironmentId } from "./environments";
import { conversationRows } from "./conversationRows";

import { connectionAtomRuntime } from "../connection/runtime";
import { useEnvironmentQuery } from "./query";

export const collabRooms = createCollabRoomAtoms(connectionAtomRuntime);

const NONE: ReadonlyArray<CollabRoom> = [];

/** The environment's rooms, the most recently active first. */
export function useCollabRooms(environmentId: EnvironmentId | null): ReadonlyArray<CollabRoom> {
  return (useRoomSnapshot(environmentId) ?? NONE).toSorted((left, right) =>
    right.updatedAt.localeCompare(left.updatedAt),
  );
}

function useRoomSnapshot(environmentId: EnvironmentId | null) {
  return useEnvironmentQuery(
    environmentId === null ? null : collabRooms.list({ environmentId, input: {} }),
  ).data;
}

/** Show each room once, including rooms linked to pre-existing conversations. */
export function useConversationRows(project: ScopedProjectRef | null) {
  const environmentId = usePrimaryEnvironmentId();
  return conversationRows(
    useVisibleThreadShells(),
    useRoomSnapshot(environmentId),
    environmentId,
    project,
  );
}

/** The sessions that belong to rooms, as scoped thread keys: the sidebar keeps them out of its list. */
export function useCollabRoomThreadKeys(environmentId: EnvironmentId | null): ReadonlySet<string> {
  const rooms = useRoomSnapshot(environmentId);
  const shells = useQuietThreadShells();
  if (rooms === null || environmentId === null) {
    // The shell can arrive first on a slow link. After a successful subscription
    // an empty room list is authoritative: removing a room preserves its chats.
    return new Set(
      shells
        .filter(
          (t) =>
            (environmentId === null || t.environmentId === environmentId) &&
            t.id.startsWith("thread:room:"),
        )
        .map((t) => scopedThreadKey(scopeThreadRef(t.environmentId, t.id))),
    );
  }
  const keys = new Set(
    rooms.flatMap((room) =>
      room.members.map((member) => scopedThreadKey(scopeThreadRef(environmentId, member.threadId))),
    ),
  );
  // The sidebar only subscribes to the primary environment's rooms; hide reserved room ids from other environments too.
  for (const shell of shells) {
    if (shell.environmentId !== environmentId && shell.id.startsWith("thread:room:")) {
      keys.add(scopedThreadKey(scopeThreadRef(shell.environmentId, shell.id)));
    }
  }
  return keys;
}
