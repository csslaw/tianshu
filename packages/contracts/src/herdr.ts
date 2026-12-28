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

export const HerdrTerminal = Schema.Struct({
  address: HerdrTarget.fields.address,
  createdAt: NonNegativeInt,
  title: Schema.String,
  program: Schema.String,
  workspace: Schema.String,
  status: Schema.Literals(["idle", "working", "blocked", "done", "error", "unknown", "finished"]),
  exitCode: Schema.NullOr(Schema.Int),
  updatedAt: NonNegativeInt,
});
export type HerdrTerminal = typeof HerdrTerminal.Type;

export const HerdrSnapshot = Schema.Struct({
  coreId: HerdrTarget.fields.coreId,
  version: Schema.String,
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
  reason: Schema.Literals(["offline", "incompatible", "timeout", "tooLarge", "unavailable"]),
}) {}
export const isHerdrError = Schema.is(HerdrError);
