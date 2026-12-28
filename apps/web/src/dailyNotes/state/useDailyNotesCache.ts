import type { EnvironmentId } from "@t3tools/contracts";
import { useState } from "react";

import { useConnectedEnvironmentIds, usePrimaryEnvironmentId } from "~/state/environments";

import { getDailyNotesCache } from "../store/cache-registry";
import type { TodayPageStoreCache } from "../store/page-cache";

export function useDailyNotesCache(): TodayPageStoreCache | null {
  const primary = usePrimaryEnvironmentId();
  const connected = useConnectedEnvironmentIds();
  const [opened, setOpened] = useState<EnvironmentId | null>(null);

  // The catalog can restore the ID before RPC is ready. Keep the editor and its unsaved
  // changes mounted on a later disconnect, but never carry them to another environment.
  const target =
    primary !== null && (opened === primary || connected.includes(primary)) ? primary : null;
  if (target !== opened) setOpened(target);
  return target === null ? null : getDailyNotesCache(target);
}
