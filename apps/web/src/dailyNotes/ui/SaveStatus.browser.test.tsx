import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import type { TodayPageStoreCache } from "../store/page-cache";
import type { TodaySaveState } from "../store/page-store";
import { DailyNotesSaveStatus } from "./SaveStatus";

function cacheIn(state: TodaySaveState) {
  const flushAll = vi.fn(async () => {});
  const cache = {
    saveState: () => state,
    subscribeSaveState: () => () => {},
    flushAll,
  } as unknown as TodayPageStoreCache;
  return { cache, flushAll };
}

it.each<TodaySaveState>(["saved", "unsaved"])(
  "says nothing while the page is %s",
  async (state) => {
    await using screen = await render(<DailyNotesSaveStatus cache={cacheIn(state).cache} />);
    await expect.element(screen.getByTestId("daily-notes-save-status")).not.toBeInTheDocument();
  },
);

it("shows that an unsaved page is being retried", async () => {
  await using screen = await render(<DailyNotesSaveStatus cache={cacheIn("retrying").cache} />);
  await expect.element(screen.getByRole("status")).toHaveTextContent("Not saved · retrying");
});

it("shows a failed save and retries it on demand", async () => {
  const { cache, flushAll } = cacheIn("failed");
  await using screen = await render(<DailyNotesSaveStatus cache={cache} />);
  const alert = screen.getByRole("alert");
  await expect.element(alert).toBeVisible();
  expect(alert.element().textContent).toContain("Save failed");
  await screen.getByRole("button", { name: "Retry" }).click();
  expect(flushAll).toHaveBeenCalledTimes(1);
});
