// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import {
  HerdrError,
  isHerdrError,
  type HerdrControlInput,
  type HerdrTarget,
  type HerdrSnapshot,
  type HerdrSnapshotInput,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as ServerConfig from "../config.ts";
import { controlCore, observeCore } from "./core.ts";
import { NativeChatIndex } from "./nativeChat.ts";
import { nativeLaunch } from "./native.ts";

export class Herdr extends Context.Service<
  Herdr,
  {
    readonly control: (input: HerdrControlInput) => Effect.Effect<HerdrTarget, HerdrError>;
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
  const history = new NativeChatIndex();
  const clock = yield* Clock.Clock;
  const now = () => clock.currentTimeMillisUnsafe();
  const local = Option.getOrUndefined(yield* Effect.serviceOption(ServerConfig.ServerConfig));
  const launch = nativeLaunch(yield* HostProcess.Environment, local?.attachmentsDir);
  const control = Effect.fn("Herdr.control")(function* (input: HerdrControlInput) {
    if (!socket || !launch) return yield* new HerdrError({ reason: "unsupported" });
    return yield* Effect.tryPromise({
      try: (signal) => controlCore(socket, input, signal, launch, now),
      catch: (error) => (isHerdrError(error) ? error : new HerdrError({ reason: "uncertain" })),
    }).pipe(
      Effect.timeoutOrElse({
        // Herdr lets the user finish an unsent draft for up to 60 seconds before pasting.
        duration:
          input.action.kind === "delegate"
            ? "240 seconds"
            : input.action.kind === "send" || input.action.kind === "resume"
              ? "75 seconds"
              : "12 seconds",
        orElse: () => Effect.fail(new HerdrError({ reason: "uncertain" })),
      }),
    );
  });
  const snapshot = Effect.fn("Herdr.snapshot")(function* (input: HerdrSnapshotInput) {
    if (!socket) return yield* new HerdrError({ reason: "offline" });
    return yield* Effect.tryPromise({
      try: (signal) => observeCore(socket, input, signal, launch, history),
      catch: (error) => (isHerdrError(error) ? error : new HerdrError({ reason: "offline" })),
    }).pipe(
      Effect.timeoutOrElse({
        duration: "4 seconds",
        orElse: () => Effect.fail(new HerdrError({ reason: "timeout" })),
      }),
    );
  });
  return Herdr.of({ snapshot, control });
});
export const layer = Layer.effect(Herdr, make);

export const unavailable = Herdr.of({
  control: Effect.fn("Herdr.control")(() => Effect.fail(new HerdrError({ reason: "unsupported" }))),
  snapshot: Effect.fn("Herdr.snapshot")(() => Effect.fail(new HerdrError({ reason: "offline" }))),
});
