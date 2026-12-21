import { useSyncExternalStore } from "react";

import { Button } from "~/components/ui/button";
import { useUiText } from "~/i18n/useUiText";

import type { TodayPageStoreCache } from "../store/page-cache";

const noopSubscribe = () => () => {};
const savedState = () => "saved" as const;

/** Shows only while a save is failing; a healthy page says nothing. */
export function DailyNotesSaveStatus(props: { cache: TodayPageStoreCache | null }) {
  const uiText = useUiText();
  const { cache } = props;
  const state = useSyncExternalStore(
    cache ? cache.subscribeSaveState : noopSubscribe,
    cache ? cache.saveState : savedState,
  );
  if (!cache || (state !== "retrying" && state !== "failed")) return null;
  if (state === "retrying") {
    return (
      <span
        role="status"
        data-testid="daily-notes-save-status"
        className="px-1 text-xs text-warning-foreground"
      >
        {uiText("Not saved · retrying")}
      </span>
    );
  }
  return (
    <span
      role="alert"
      data-testid="daily-notes-save-status"
      className="flex items-center gap-1 text-xs text-destructive-foreground"
    >
      {uiText("Save failed")}
      <Button size="xs" variant="ghost" onClick={() => void cache.flushAll()}>
        {uiText("Retry")}
      </Button>
    </span>
  );
}
