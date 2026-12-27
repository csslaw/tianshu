import { describe, expect, it } from "vite-plus/test";

import { LoroDoc } from "../loro";
import type { TodayDate } from "../model/dates";
import { parseTodayPasteText } from "../model/outline";
import { createTodayPageStoreCache } from "./page-cache";
import type { DailyNoteSaveResult, DailyNotesRepoPort } from "./repo-port";

const DATE = "2026-12-20" as TodayDate;

function fakeRepo(failFirst: number) {
  const saves: Uint8Array[] = [];
  let attempts = 0;
  let loads = 0;
  const repo: DailyNotesRepoPort = {
    list: async () => [],
    load: async () => {
      loads += 1;
      return saves.length === 0
        ? { revision: 0, snapshot: null }
        : { revision: saves.length, snapshot: saves.at(-1)! };
    },
    save: async (input): Promise<DailyNoteSaveResult> => {
      attempts += 1;
      if (attempts <= failFirst) throw new Error("offline");
      saves.push(input.snapshot);
      return { status: "saved", revision: saves.length };
    },
  };
  return { repo, saves, attempts: () => attempts, loads: () => loads };
}

function fakeTimers() {
  const pending = new Set<() => void>();
  return {
    setTimer: (callback: () => void) => {
      pending.add(callback);
      return () => {
        pending.delete(callback);
      };
    },
    count: () => pending.size,
    fire: async () => {
      const callbacks = [...pending];
      pending.clear();
      for (const callback of callbacks) callback();
      await settle();
    },
  };
}

async function settle() {
  for (let index = 0; index < 50; index += 1) await Promise.resolve();
}

function textOf(snapshot: Uint8Array) {
  const doc = new LoroDoc();
  doc.import(snapshot);
  return JSON.stringify(doc.toJSON());
}

function openCache(failFirst: number) {
  const fake = fakeRepo(failFirst);
  const timers = fakeTimers();
  const cache = createTodayPageStoreCache({
    repo: fake.repo,
    releaseDelayMs: 30_000,
    idleCap: 8,
    setTimer: timers.setTimer,
    retryDelayMs: () => 1000,
  });
  return { cache, timers, ...fake };
}

async function typeThenRelease(cache: ReturnType<typeof openCache>["cache"], text: string) {
  const store = await cache.acquire(DATE);
  store.outline.paste({ kind: "page-start" }, parseTodayPasteText(text));
  cache.releaseRef(DATE);
  await cache.releaseIdle();
  return store;
}

describe("Daily note pages released while a save is failing", () => {
  it("keeps retrying after release until the edit is saved", async () => {
    const { cache, timers, saves } = openCache(2);
    await typeThenRelease(cache, "keep me");

    expect(saves).toHaveLength(0);
    expect(cache.saveState()).toBe("retrying");
    expect(timers.count()).toBe(1);

    await timers.fire();
    expect(saves).toHaveLength(0);
    expect(cache.saveState()).toBe("retrying");

    await timers.fire();
    expect(saves).toHaveLength(1);
    expect(textOf(saves[0]!)).toContain("keep me");
    expect(cache.saveState()).toBe("saved");
    expect(timers.count()).toBe(0);
  });

  it("keeps showing the failure after release once saves keep failing", async () => {
    const { cache, timers, saves } = openCache(5);
    const seen: string[] = [];
    cache.subscribeSaveState(() => seen.push(cache.saveState()));
    await typeThenRelease(cache, "keep me");
    for (let round = 0; round < 3; round += 1) await timers.fire();

    expect(cache.saveState()).toBe("failed");
    expect(saves).toHaveLength(0);
    expect(seen.at(-1)).toBe("failed");

    await timers.fire();
    await timers.fire();
    expect(saves).toHaveLength(1);
    expect(cache.saveState()).toBe("saved");
  });

  it("gives the unsaved content back when the day is opened again", async () => {
    const { cache, timers, saves, loads } = openCache(2);
    const first = await typeThenRelease(cache, "keep me");

    const second = await cache.acquire(DATE);
    expect(second).toBe(first);
    expect(second.getSnapshot().visible.map((node) => node.text)).toEqual(["keep me"]);
    expect(loads()).toBe(1);
    expect(cache.saveState()).toBe("retrying");

    await timers.fire();
    await timers.fire();
    expect(saves).toHaveLength(1);
    expect(textOf(saves[0]!)).toContain("keep me");
    expect(cache.saveState()).toBe("saved");
    expect(cache.peek(DATE)).toBe(second);
  });

  it("flushAll reports whether everything was saved and never rejects", async () => {
    const { cache, timers } = openCache(2);
    await typeThenRelease(cache, "keep me");

    await expect(cache.flushAll()).resolves.toBe(false);
    expect(cache.saveState()).toBe("retrying");
    expect(timers.count()).toBe(1);
    await expect(cache.flushAll()).resolves.toBe(true);
    expect(cache.saveState()).toBe("saved");
  });

  it("releases a new page after the writer erases its only offline draft", async () => {
    const { cache, timers, attempts } = openCache(1);
    const draft = await cache.acquire(DATE);
    draft.outline.paste({ kind: "page-start" }, parseTodayPasteText("temporary"));
    expect(await cache.flushAll()).toBe(false);
    expect(cache.saveState()).toBe("retrying");

    draft.outline.deleteNodes(draft.getSnapshot().visible.map((node) => node.id));
    expect(await cache.flushAll()).toBe(true);
    expect(cache.saveState()).toBe("saved");
    expect(attempts()).toBe(1);
    expect(timers.count()).toBe(0);

    cache.releaseRef(DATE);
    await cache.releaseIdle();
    expect(await cache.acquire(DATE)).not.toBe(draft);
    await cache.disposeAll();
  });

  it("releases a saved page without leaving anything behind", async () => {
    const { cache, timers, saves } = openCache(0);
    const first = await typeThenRelease(cache, "done");
    expect(saves).toHaveLength(1);
    expect(cache.saveState()).toBe("saved");
    expect(timers.count()).toBe(0);
    const second = await cache.acquire(DATE);
    expect(second).not.toBe(first);
    expect(second.getSnapshot().visible.map((node) => node.text)).toEqual(["done"]);
  });
});
