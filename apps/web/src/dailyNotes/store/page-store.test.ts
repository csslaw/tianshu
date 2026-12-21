import { describe, expect, it } from "vite-plus/test";

import { LoroDoc } from "../loro";
import type { TodayDate } from "../model/dates";
import { parseTodayPasteText } from "../model/outline";
import { createTodayPageStore, type TodaySaveState } from "./page-store";
import type { DailyNoteSaveResult } from "./repo-port";

const DATE = "2026-12-20" as TodayDate;

function openStore(save: () => Promise<DailyNoteSaveResult>) {
  const store = createTodayPageStore({
    date: DATE,
    doc: new LoroDoc(),
    revision: 0,
    repo: { save, load: async () => ({ revision: 0, snapshot: null }) },
    setTimer: () => () => {},
    retryDelayMs: () => 1000,
  });
  const seen: TodaySaveState[] = [];
  store.subscribeSaveState(() => seen.push(store.saveState()));
  return { store, seen };
}

const type = (store: ReturnType<typeof openStore>["store"], text: string) =>
  store.outline.paste({ kind: "page-start" }, parseTodayPasteText(text));

describe("Daily note save state", () => {
  it("reports retrying, then failed once saves keep failing, and recovers to saved", async () => {
    let succeed = false;
    const { store, seen } = openStore(async () => {
      if (!succeed) throw new Error("offline");
      return { status: "saved", revision: 1 };
    });
    expect(store.saveState()).toBe("saved");

    type(store, "hello");
    expect(store.saveState()).toBe("unsaved");

    await store.flush();
    expect(store.saveState()).toBe("retrying");
    await store.flush();
    expect(store.saveState()).toBe("retrying");
    await store.flush();
    expect(store.saveState()).toBe("failed");

    succeed = true;
    await store.flush();
    expect(store.saveState()).toBe("saved");
    expect(seen).toEqual(["unsaved", "retrying", "failed", "saved"]);
  });

  it("stays saved while saves succeed", async () => {
    const { store, seen } = openStore(async () => ({ status: "saved", revision: 1 }));
    type(store, "hello");
    await store.flush();
    expect(store.saveState()).toBe("saved");
    expect(seen).toEqual(["unsaved", "saved"]);
  });

  it("flush says whether everything was saved instead of throwing", async () => {
    let succeed = false;
    const { store } = openStore(async () => {
      if (!succeed) throw new Error("offline");
      return { status: "saved", revision: 1 };
    });
    type(store, "hello");
    expect(await store.flush()).toBe(false);
    succeed = true;
    expect(await store.flush()).toBe(true);
  });
});
