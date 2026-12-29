import * as Schema from "effect/Schema";
export type Fields = Record<string, unknown>;

export function fields(value: unknown): Fields {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Fields)
    : {};
}

export function rows(value: unknown): Fields[] {
  return Array.isArray(value) ? value.map(fields) : [];
}

export function string(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value : undefined;
}

export function rawString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

export function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => !!string(v)) : [];
}

export class DirectError extends Schema.TaggedError<DirectError>()("DirectError", {
  reason: Schema.Literals([
    "offline",
    "incompatible",
    "account",
    "request",
    "ambiguous",
    "missing",
    "model",
    "attachment",
    "unconfirmed",
    "turn",
    "unauthorized",
    "busy",
    "too-large",
    "timeout",
    "interrupted",
    "unsupported",
  ]),
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    return {
      offline: "Cannot reach the native client. Check the connection and try again.",
      incompatible: "The installed client uses an incompatible protocol.",
      account: "No online account with a remote Claude Code workbench is available.",
      request: "The native client rejected this request.",
      ambiguous: "Several accounts or workbenches match. Choose the target in provider settings.",
      missing: "The original native session is unavailable. No new session was started.",
      model: "The requested model or reasoning effort is unavailable on this machine.",
      attachment: "The attachment could not be verified or transferred.",
      unconfirmed:
        "The connection closed before delivery was confirmed. Inspect the native session before resending.",
      turn: "The native turn failed.",
      unauthorized: "The selected account no longer has access to this session.",
      busy: "Another turn is already running in this session.",
      "too-large": "The native client reply exceeded the size limit.",
      timeout: "The native client did not respond.",
      interrupted: "The native turn was interrupted.",
      unsupported: "The native client does not support this operation.",
    }[this.reason];
  }
}
export const isDirectError = Schema.is(DirectError);

export function previousSessionIds(saved: Fields, key: "zcodeSid" | "dsh") {
  const aliases = new Map<string, string[]>();
  for (const [previous, value] of Object.entries(saved)) {
    const id = string(fields(value)[key]);
    if (!id || id === previous || !previous.trim() || previous.length > 1024) continue;
    const grouped = aliases.get(id) ?? [];
    grouped.push(previous);
    aliases.set(id, grouped);
  }
  return aliases;
}
