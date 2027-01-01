import * as Schema from "effect/Schema";
import { NonNegativeInt, ProjectId } from "./baseSchemas.ts";
import {
  ChatFileAttachment,
  ChatImageAttachment,
  PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
} from "./chatAttachment.ts";

const NativeFiles = Schema.Array(Schema.Union([ChatImageAttachment, ChatFileAttachment])).check(
  Schema.isMaxLength(PROVIDER_SEND_TURN_MAX_ATTACHMENTS),
);

// A short address can be reused by a different Core or a new terminal.
export const HerdrTarget = Schema.Struct({
  coreId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128)),
  address: Schema.String.check(Schema.isPattern(/^t[0-9a-z]{1,31}$/)),
  createdAt: NonNegativeInt,
});
export type HerdrTarget = typeof HerdrTarget.Type;

const HerdrConversationRequest = Schema.Struct({
  screen: Schema.Boolean,
  revision: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(96))),
  before: Schema.optionalKey(NonNegativeInt),
});
export type HerdrConversationRequest = typeof HerdrConversationRequest.Type;

export const HerdrChatMessage = Schema.Struct({
  offset: NonNegativeInt,
  role: Schema.Literals(["user", "assistant", "tool"]),
  text: Schema.String,
  time: NonNegativeInt,
  from: Schema.optionalKey(HerdrTarget.fields.address),
  attachments: Schema.optionalKey(NativeFiles),
});
export type HerdrChatMessage = typeof HerdrChatMessage.Type;

const HerdrConversation = Schema.Struct({
  revision: Schema.String,
  before: Schema.NullOr(NonNegativeInt),
  messages: Schema.optionalKey(Schema.Array(HerdrChatMessage)),
});
export type HerdrConversation = typeof HerdrConversation.Type;

export const HerdrSnapshotInput = Schema.Struct({
  projectId: Schema.optionalKey(ProjectId),
  target: Schema.NullOr(HerdrTarget),
  includeFinished: Schema.Boolean,
  chat: Schema.optionalKey(Schema.Boolean),
  conversation: Schema.optionalKey(HerdrConversationRequest),
});
export type HerdrSnapshotInput = typeof HerdrSnapshotInput.Type;

export const HERDR_AGENT_KINDS = [
  "claude",
  "codex",
  "agy",
  "grok",
  "opencode",
  "pi",
  "omp",
  "amp",
  "devin",
  "hermes",
] as const;
export const HerdrAgent = Schema.Literals(HERDR_AGENT_KINDS);
export type HerdrAgent = typeof HerdrAgent.Type;

export const HERDR_EFFORT_LEVELS = [
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
] as const;
export const HerdrEffort = Schema.Literals(HERDR_EFFORT_LEVELS);
export type HerdrEffort = typeof HerdrEffort.Type;

export const HerdrPermissionMode = Schema.Literals(["ask", "bypass"]);
export type HerdrPermissionMode = typeof HerdrPermissionMode.Type;

export const HerdrModelId = Schema.String.check(Schema.isPattern(/^[\w][\w./:@[\]-]{0,120}$/));
export type HerdrModelId = typeof HerdrModelId.Type;

export const HerdrAgentModel = Schema.Struct({
  id: HerdrModelId,
  label: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(160))),
  group: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(80))),
  efforts: Schema.optionalKey(Schema.Array(HerdrEffort)),
  defaultEffort: Schema.optionalKey(HerdrEffort),
});
export type HerdrAgentModel = typeof HerdrAgentModel.Type;

export const HerdrSlashCommand = Schema.Struct({
  name: Schema.String.check(Schema.isPattern(/^[\w:.-]{1,80}$/)),
  description: Schema.String.check(Schema.isMaxLength(200)),
  hint: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(80))),
  source: Schema.Literals(["builtin", "command", "skill", "prompt"]),
});
export type HerdrSlashCommand = typeof HerdrSlashCommand.Type;

export const HerdrStartOptions = Schema.Struct({
  model: Schema.optionalKey(HerdrModelId),
  effort: Schema.optionalKey(HerdrEffort),
  permissionMode: Schema.optionalKey(HerdrPermissionMode),
});
export type HerdrStartOptions = typeof HerdrStartOptions.Type;
export const HerdrMessage = Schema.String.check(
  Schema.isMaxLength(16384),
  Schema.isPattern(/\S/u),
  Schema.isPattern(/^[^\x00-\x09\x0b-\x1f\x7f-\x9f]*$/u),
);

const ProjectBinding = Schema.String.check(Schema.isPattern(/^[0-9a-f-]{36}$/));

export const HerdrControlInput = Schema.Struct({
  project: Schema.optionalKey(Schema.Struct({ id: ProjectId, binding: ProjectBinding })),
  coreId: HerdrTarget.fields.coreId,
  action: Schema.Union([
    Schema.Struct({
      kind: Schema.Literal("start"),
      agent: HerdrAgent,
      parent: Schema.NullOr(HerdrTarget),
      model: Schema.optionalKey(HerdrModelId),
      effort: Schema.optionalKey(HerdrEffort),
      permissionMode: Schema.optionalKey(HerdrPermissionMode),
    }),
    Schema.Struct({
      kind: Schema.Literal("send"),
      target: HerdrTarget,
      from: Schema.NullOr(HerdrTarget),
      text: HerdrMessage,
      attachments: Schema.optionalKey(NativeFiles),
    }),
    Schema.Struct({
      kind: Schema.Literal("delegate"),
      target: HerdrTarget,
      from: HerdrTarget,
      text: HerdrMessage,
      attachments: Schema.optionalKey(NativeFiles),
    }),
    Schema.Struct({
      kind: Schema.Literal("key"),
      target: HerdrTarget,
      key: Schema.Literals(["up", "down", "left", "right", "enter", "esc", "tab"]),
    }),
    Schema.Struct({ kind: Schema.Literals(["interrupt", "end", "resume"]), target: HerdrTarget }),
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
      projectId: Schema.optionalKey(ProjectId),
      origin: Schema.optionalKey(HerdrTarget),
      archived: Schema.optionalKey(Schema.Boolean),
      resumeCount: Schema.optionalKey(NonNegativeInt),
      caption: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(160))),
      model: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(160))),
      effort: Schema.optionalKey(HerdrEffort),
      permissionMode: Schema.optionalKey(HerdrPermissionMode),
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
      chatProjectId: Schema.optionalKey(Schema.String),
      chatRootHash: Schema.optionalKey(Schema.Int),
      projectBinding: Schema.optionalKey(ProjectBinding),
      persistent: Schema.optionalKey(Schema.Boolean),
      files: Schema.optionalKey(Schema.Boolean),
      agents: Schema.Array(
        Schema.Struct({
          agent: HerdrAgent,
          launcher: Schema.String,
          canRelay: Schema.Boolean,
          hasTranscript: Schema.optionalKey(Schema.Boolean),
          model: Schema.NullOr(Schema.String),
          defaultModel: Schema.optionalKey(Schema.NullOr(HerdrModelId)),
          defaultEffort: Schema.optionalKey(Schema.NullOr(HerdrEffort)),
          efforts: Schema.optionalKey(Schema.Array(HerdrEffort)),
          supportsPermissionMode: Schema.optionalKey(Schema.Boolean),
          models: Schema.optionalKey(Schema.Array(HerdrAgentModel)),
          commands: Schema.optionalKey(Schema.Array(HerdrSlashCommand)),
        }),
      ),
    }),
  ),
  terminals: Schema.Array(HerdrTerminal),
  hiddenFinished: NonNegativeInt,
  conversation: Schema.optionalKey(HerdrConversation),
  nativeExit: Schema.optionalKey(Schema.Struct({ agent: HerdrAgent, code: Schema.Int })),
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
    "history",
    "attachment",
  ]),
}) {}
export const isHerdrError = Schema.is(HerdrError);
