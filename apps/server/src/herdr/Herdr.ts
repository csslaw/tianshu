// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import {
  HerdrError,
  isHerdrError,
  type HerdrSnapshot,
  type HerdrSnapshotInput,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { observeCore } from "./core.ts";

export class Herdr extends Context.Service<
  Herdr,
  {
    readonly snapshot: (input: HerdrSnapshotInput) => Effect.Effect<HerdrSnapshot, HerdrError>;
  }
>()("t3/herdr/Herdr") {}

// Only the destination server can select the local Core. No socket path or command crosses the wire.
const endpoint = Effect.gen(function* () {
  const env = yield* HostProcess.Environment;
  const platform = yield* HostProcess.Platform;
  if (env.HC_SOCKET) return env.HC_SOCKET;
  const session = env.HC_SESSION?.trim() || "default";
  if (session === "." || session === ".." || /[\p{Cc}/\\:*?"<>|]/u.test(session)) return null;
  if (platform === "win32") {
    const user = (env.USERNAME ?? "").replace(/[^a-zA-Z0-9]/g, "");
    return `\\\\.\\pipe\\herdr-core-${user}-${session}.sock`;
  }
  const uid = yield* HostProcess.UserId;
  const run = uid === undefined ? null : `/run/user/${uid}`;
  const runtime =
    env.XDG_RUNTIME_DIR ||
    (run &&
      (yield* Effect.try({
        try: () => (NodeFS.statSync(run, { throwIfNoEntry: false })?.isDirectory() ? run : null),
        catch: () => new HerdrError({ reason: "offline" }),
      }).pipe(Effect.orElseSucceed(() => null))));
  const home = yield* HostProcess.HomeDirectory;
  const state = env.XDG_STATE_HOME || NodePath.join(home, ".local", "state");
  const directory = runtime
    ? NodePath.join(runtime, "herdr-core")
    : NodePath.join(state, "herdr-core", session);
  return NodePath.join(directory, session + ".sock");
});

const make = Effect.gen(function* () {
  const socket = yield* endpoint;
  const snapshot = Effect.fn("Herdr.snapshot")(function* (input: HerdrSnapshotInput) {
    if (!socket) return yield* new HerdrError({ reason: "offline" });
    return yield* Effect.tryPromise({
      try: (signal) => observeCore(socket, input, signal),
      catch: (error) => (isHerdrError(error) ? error : new HerdrError({ reason: "offline" })),
    }).pipe(
      Effect.timeoutOrElse({
        duration: "4 seconds",
        orElse: () => Effect.fail(new HerdrError({ reason: "timeout" })),
      }),
    );
  });
  return Herdr.of({ snapshot });
});
export const layer = Layer.effect(Herdr, make);

export const unavailable = Herdr.of({
  snapshot: Effect.fn("Herdr.snapshot")(() => Effect.fail(new HerdrError({ reason: "offline" }))),
});
