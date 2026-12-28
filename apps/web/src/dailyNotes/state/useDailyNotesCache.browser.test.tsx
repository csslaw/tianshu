import { EnvironmentId } from "@t3tools/contracts";
import { useLayoutEffect } from "react";
import { expect, it, vi } from "vite-plus/test";

import { useConnectedEnvironmentIds, usePrimaryEnvironmentId } from "~/state/environments";

import { render } from "../../../test/render";
import type { TodayPageStoreCache } from "../store/page-cache";
import { useDailyNotesCache } from "./useDailyNotesCache";

vi.mock("~/state/environments", () => ({
  usePrimaryEnvironmentId: vi.fn(),
  useConnectedEnvironmentIds: vi.fn(),
}));

it("waits for the primary connection, retains the open note on disconnect and isolates other hosts", async () => {
  const first = EnvironmentId.make("bookshop");
  const second = EnvironmentId.make("warehouse");
  const primary = vi.mocked(usePrimaryEnvironmentId).mockReset().mockReturnValue(first);
  const online = vi.mocked(useConnectedEnvironmentIds).mockReset().mockReturnValue([second]);
  const seen: (TodayPageStoreCache | null)[] = [];
  function Probe() {
    const cache = useDailyNotesCache();
    useLayoutEffect(() => {
      seen.push(cache);
    });
    return null;
  }

  await using screen = await render(<Probe />);
  expect(seen.at(-1)).toBeNull();
  online.mockReturnValue([first]);
  await screen.rerender(<Probe />);
  const open = seen.at(-1);
  expect(open).toBeTruthy();
  online.mockReturnValue([]);
  await screen.rerender(<Probe />);
  expect(seen.at(-1)).toBe(open);
  primary.mockReturnValue(second);
  await screen.rerender(<Probe />);
  expect(seen.at(-1)).toBeNull();
  online.mockReturnValue([second]);
  await screen.rerender(<Probe />);
  expect(seen.at(-1)).toBeTruthy();
  expect(seen.at(-1)).not.toBe(open);
});
