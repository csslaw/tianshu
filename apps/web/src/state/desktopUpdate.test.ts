import type { DesktopUpdateState } from "@t3tools/contracts";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { AtomRegistry } from "effect/reactivity";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  createDesktopUpdateStateAtom,
  resetNotifiedAvailableUpdatesForTest,
} from "./desktopUpdate";

const baseState: DesktopUpdateState = {
  enabled: true,
  status: "idle",
  channel: "latest",
  currentVersion: "1.0.0",
  hostArch: "x64",
  appArch: "x64",
  runningUnderArm64Translation: false,
  availableVersion: null,
  downloadedVersion: null,
  releaseNotes: [],
  omittedReleaseCount: 0,
  downloadPercent: null,
  checkedAt: null,
  message: null,
  errorContext: null,
  canRetry: false,
};

afterEach(() => {
  resetNotifiedAvailableUpdatesForTest();
  vi.restoreAllMocks();
});

describe("desktopUpdateStateAtom", () => {
  it("does not let a slower initial read overwrite a newer update event", async () => {
    let resolveInitial: ((state: DesktopUpdateState) => void) | undefined;
    let listener: ((state: DesktopUpdateState) => void) | undefined;
    const atom = createDesktopUpdateStateAtom(() => ({
      getUpdateState: () =>
        new Promise<DesktopUpdateState>((resolve) => {
          resolveInitial = resolve;
        }),
      onUpdateState: (nextListener) => {
        listener = nextListener;
        return () => undefined;
      },
    }));
    const registry = AtomRegistry.make();
    registry.mount(atom);

    await vi.waitFor(() => expect(listener).toBeDefined());
    const newerState: DesktopUpdateState = { ...baseState, status: "checking" };
    listener?.(newerState);
    resolveInitial?.(baseState);

    await vi.waitFor(() => {
      expect(AsyncResult.getOrElse(registry.get(atom), () => null)).toEqual(newerState);
    });
    registry.dispose();
  });

  it("notifies once per available version when transitioning to available", async () => {
    let listener: ((state: DesktopUpdateState) => void) | undefined;
    const onAvailable = vi.fn();
    const atom = createDesktopUpdateStateAtom(
      () => ({
        getUpdateState: async () => baseState,
        onUpdateState: (nextListener) => {
          listener = nextListener;
          return () => undefined;
        },
      }),
      onAvailable,
    );
    const registry = AtomRegistry.make();
    registry.mount(atom);

    await vi.waitFor(() => expect(listener).toBeDefined());
    const available42: DesktopUpdateState = {
      ...baseState,
      status: "available",
      availableVersion: "0.1.11+42",
    };
    listener?.(available42);
    // Duplicate emit while staying available should not re-toast.
    listener?.(available42);
    // Transitioning out and back to the same version should still not re-toast.
    listener?.({ ...baseState, status: "downloading", availableVersion: "0.1.11+42" });
    listener?.(available42);

    expect(onAvailable).toHaveBeenCalledTimes(1);
    expect(onAvailable).toHaveBeenCalledWith(available42, expect.anything());

    // A newer version notifies again.
    const available43: DesktopUpdateState = {
      ...baseState,
      status: "available",
      availableVersion: "0.1.11+43",
    };
    listener?.(available43);
    expect(onAvailable).toHaveBeenCalledTimes(2);
    expect(onAvailable).toHaveBeenLastCalledWith(available43, expect.anything());
    registry.dispose();
  });
});
