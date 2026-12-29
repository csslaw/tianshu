import { RemoteWorkbenchRequest, RemoteWorkbenchState } from "@t3tools/contracts";
import { desktopController } from "@t3tools/provider-direct/desktop";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as DesktopEnvironment from "../../app/DesktopEnvironment.ts";
import { DesktopIpc, makeIpcMethod } from "../DesktopIpc.ts";
import { REMOTE_WORKBENCH_CHANNEL } from "../channels.ts";

export const installRemoteWorkbench = Effect.fn("desktop.remoteWorkbench.install")(function* () {
  const app = yield* DesktopEnvironment.DesktopEnvironment;
  const ipc = yield* DesktopIpc;
  const controller = desktopController(app, process.env);
  yield* Effect.addFinalizer(() => Effect.sync(controller.close));
  yield* Effect.promise(controller.restore).pipe(Effect.forkScoped);
  const valid = Schema.is(RemoteWorkbenchRequest);
  yield* ipc.handle(
    makeIpcMethod({
      channel: REMOTE_WORKBENCH_CHANNEL,
      // Keep invalid credential payloads out of the IPC schema-error reporter.
      payload: Schema.Unknown,
      result: RemoteWorkbenchState,
      handler: Effect.fn("desktop.remoteWorkbench.request")((payload) =>
        Effect.promise(async () => {
          if (!valid(payload))
            return { status: "refused" as const, accounts: [], address: "", terminal: null };
          return controller.request(payload);
        }),
      ),
    }),
  );
});
