import * as Schema from "effect/Schema";
import { NonNegativeInt } from "./baseSchemas.ts";

// A short address can be reused by a different Core or a new terminal.
export const HerdrTarget = Schema.Struct({
  coreId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128)),
  address: Schema.String.check(Schema.isPattern(/^t[0-9a-z]{1,31}$/)),
  createdAt: NonNegativeInt,
});
export type HerdrTarget = typeof HerdrTarget.Type;

export const HerdrSnapshotInput = Schema.Struct({
  target: Schema.NullOr(HerdrTarget),
  includeFinished: Schema.Boolean,
});
export type HerdrSnapshotInput = typeof HerdrSnapshotInput.Type;

const HerdrAgent = Schema.Literals(["claude", "codex"]);
export type HerdrAgent = typeof HerdrAgent.Type;
export const HerdrMessage = Schema.String.check(
  Schema.isMaxLength(16384),
  Schema.isPattern(/\S/u),
  Schema.isPattern(/^[^\x00-\x09\x0b-\x1f\x7f-\x9f]*$/u),
);

export const HerdrControlInput = Schema.Struct({
  coreId: HerdrTarget.fields.coreId,
  action: Schema.Union([
    Schema.Struct({
      kind: Schema.Literal("start"),
      agent: HerdrAgent,
      parent: Schema.NullOr(HerdrTarget),
    }),
    Schema.Struct({
      kind: Schema.Literal("send"),
      target: HerdrTarget,
      from: Schema.NullOr(HerdrTarget),
      text: HerdrMessage,
    }),
    Schema.Struct({
      kind: Schema.Literal("delegate"),
      target: HerdrTarget,
      from: HerdrTarget,
      text: HerdrMessage,
    }),
    Schema.Struct({
      kind: Schema.Literal("key"),
      target: HerdrTarget,
      key: Schema.Literals(["up", "down", "left", "right", "enter", "esc", "tab"]),
    }),
    Schema.Struct({ kind: Schema.Literals(["interrupt", "end"]), target: HerdrTarget }),
  ]),
});
export type HerdrControlInput = typeof HerdrControlInput.Type;

export const HerdrTerminal = Schema.Struct({
  address: HerdrTarget.fields.address,
  createdAt: NonNegativeInt,
  title: Schema.String,
  program: Schema.String,
  native: Schema.optionalKey(
    Schema.Struct({
      agent: HerdrAgent,
      parent: Schema.NullOr(HerdrTarget.fields.address),
    }),
  ),
  workspace: Schema.String,
  status: Schema.Literals(["idle", "working", "blocked", "done", "error", "unknown", "finished"]),
  exitCode: Schema.NullOr(Schema.Int),
  updatedAt: NonNegativeInt,
});
export type HerdrTerminal = typeof HerdrTerminal.Type;

export const HerdrSnapshot = Schema.Struct({
  coreId: HerdrTarget.fields.coreId,
  version: Schema.String,
  launch: Schema.optionalKey(
    Schema.Struct({
      workspace: Schema.String,
      agents: Schema.Array(
        Schema.Struct({
          agent: HerdrAgent,
          launcher: Schema.String,
          canRelay: Schema.Boolean,
          model: Schema.NullOr(Schema.String),
        }),
      ),
    }),
  ),
  terminals: Schema.Array(HerdrTerminal),
  hiddenFinished: NonNegativeInt,
  output: Schema.NullOr(
    Schema.Struct({
      text: Schema.String,
      complete: Schema.Boolean,
    }),
  ),
});
export type HerdrSnapshot = typeof HerdrSnapshot.Type;

export class HerdrError extends Schema.TaggedError<HerdrError>()("HerdrError", {
  reason: Schema.Literals([
    "offline",
    "incompatible",
    "timeout",
    "tooLarge",
    "unavailable",
    "blocked",
    "busy",
    "unsupported",
    "uncertain",
    "held",
  ]),
}) {}
export const isHerdrError = Schema.is(HerdrError);
