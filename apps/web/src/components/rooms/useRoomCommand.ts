import { type AtomCommand, type AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
import * as Cause from "effect/Cause";

import { toastManager } from "~/components/ui/toast";
import { serverCopy } from "~/i18n/serverCopy";
import { useUiText } from "~/i18n/useUiText";
import { useAtomCommand } from "~/state/use-atom-command";

function failureReason(cause: Cause.Cause<unknown>): string | undefined {
  const reason: unknown = Cause.squash(cause);
  if (typeof reason === "object" && reason !== null && "message" in reason) {
    const message = reason.message;
    if (typeof message === "string" && message.trim() !== "") return message;
  }
  return undefined;
}

/** Tells the user a room action did not go through; returns false when it failed. */
export function useRoomFailureToast(): (result: AtomCommandResult<unknown, unknown>) => boolean {
  const uiText = useUiText();
  return (result) => {
    if (result._tag === "Success") return true;
    if (Cause.hasInterruptsOnly(result.cause)) return false;
    const reason = failureReason(result.cause);
    toastManager.add({
      type: "error",
      title: uiText("The room action did not go through"),
      ...(reason === undefined ? {} : { description: serverCopy(reason) }),
    });
    return false;
  };
}

/** A room command whose failure is shown as a toast; the result still comes back to the caller. */
export function useRoomCommand<A, E, W>(command: AtomCommand<W, A, E>) {
  const run = useAtomCommand(command, { reportFailure: false });
  const report = useRoomFailureToast();
  return async (value: W) => {
    const result = await run(value);
    report(result);
    return result;
  };
}
