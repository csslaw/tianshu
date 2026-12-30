import { useAtomValue } from "@effect/atom-react";
import type { DesktopBridge, DesktopUpdateState } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { Atom } from "effect/reactivity";
import { msg } from "gt-react";

import { m } from "../i18n/messages";

type DesktopUpdateBridge = Pick<DesktopBridge, "getUpdateState" | "onUpdateState">;
type DesktopUpdateAvailableHandler = (
  state: DesktopUpdateState,
  bridge: DesktopUpdateBridge,
) => void;

const INITIAL_STATE_READ_ATTEMPT_COUNT = 3;
const notifiedAvailableVersions = new Set<string>();

export function resetNotifiedAvailableUpdatesForTest(): void {
  notifiedAvailableVersions.clear();
}

function isFullDesktopBridge(bridge: DesktopUpdateBridge): bridge is DesktopBridge {
  return "openExternal" in bridge && "downloadUpdate" in bridge && "installUpdate" in bridge;
}

const defaultOnUpdateAvailable: DesktopUpdateAvailableHandler = (state, bridge) => {
  if (typeof window === "undefined" || !isFullDesktopBridge(bridge)) return;
  void Promise.all([
    import("../components/desktopUpdate.toast"),
    import("../components/sidebar/SidebarUpdatePill"),
    import("../localApi"),
  ]).then(
    ([
      { showDesktopUpdateAvailableToast },
      { readLocalActiveRunCount, updateAndRestartLocal },
      { ensureLocalApi },
    ]) => {
      showDesktopUpdateAvailableToast(bridge, state, () => {
        void updateAndRestartLocal(bridge, state, {
          activeRunCount: readLocalActiveRunCount(),
          confirm: (message) =>
            ensureLocalApi().dialogs.confirm(message, { initialFocus: "confirm" }),
        });
      });
    },
  );
};

export class DesktopUpdateStateReadError extends Schema.TaggedError<DesktopUpdateStateReadError>()(
  "DesktopUpdateStateReadError",
  {
    attemptCount: Schema.Number,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return m(
      msg("Failed to read the initial desktop update state after {count} attempts.", {
        count: this.attemptCount,
      }),
    );
  }
}

function getDesktopUpdateBridge(): DesktopUpdateBridge | undefined {
  return typeof window === "undefined" ? undefined : window.desktopBridge;
}

export function createDesktopUpdateStateAtom(
  getBridge: () => DesktopUpdateBridge | undefined,
  onUpdateAvailable: DesktopUpdateAvailableHandler = defaultOnUpdateAvailable,
) {
  const updates = Stream.callback<DesktopUpdateState | null>((queue) =>
    Effect.gen(function* () {
      const bridge = getBridge();
      if (!bridge) {
        Queue.offerUnsafe(queue, null);
        return yield* Effect.never;
      }

      const emitState = (state: DesktopUpdateState) => {
        const availableVersion = state.availableVersion;
        const shouldNotifyAvailable =
          state.status === "available" &&
          typeof availableVersion === "string" &&
          availableVersion.length > 0 &&
          !notifiedAvailableVersions.has(availableVersion);
        Queue.offerUnsafe(queue, state);
        if (shouldNotifyAvailable && availableVersion !== null) {
          notifiedAvailableVersions.add(availableVersion);
          onUpdateAvailable(state, bridge);
        }
      };

      let receivedUpdate = false;
      yield* Effect.acquireRelease(
        Effect.sync(() =>
          bridge.onUpdateState((state) => {
            receivedUpdate = true;
            emitState(state);
          }),
        ),
        (unsubscribe) => Effect.sync(unsubscribe),
      );

      const initialState = yield* Effect.tryPromise({
        try: () => bridge.getUpdateState(),
        catch: (cause) =>
          new DesktopUpdateStateReadError({
            attemptCount: INITIAL_STATE_READ_ATTEMPT_COUNT,
            cause,
          }),
      }).pipe(
        Effect.retry({ times: INITIAL_STATE_READ_ATTEMPT_COUNT - 1 }),
        Effect.catchTags({
          DesktopUpdateStateReadError: (error) =>
            Effect.logError(error.message, {
              error,
              errorTag: error._tag,
              attemptCount: error.attemptCount,
            }).pipe(Effect.as(null)),
        }),
      );
      if (!receivedUpdate && initialState !== null) {
        emitState(initialState);
      }

      return yield* Effect.never;
    }),
  );

  return Atom.make(updates, { initialValue: null }).pipe(
    Atom.keepAlive,
    Atom.withLabel("desktop:update-state"),
  );
}

export const desktopUpdateStateAtom = createDesktopUpdateStateAtom(getDesktopUpdateBridge);

export function useDesktopUpdateState(): DesktopUpdateState | null {
  return AsyncResult.getOrElse(useAtomValue(desktopUpdateStateAtom), () => null);
}
