// @effect-diagnostics nodeBuiltinImport:off -- Opaque reply addresses are hashed before crossing the client boundary.
import * as NodeCrypto from "node:crypto";
import type { ProviderApprovalDecision, ProviderUserInputAnswers } from "@t3tools/contracts";
import type { DirectEvent } from "../client.ts";
import { DirectError, fields, string, strings, type Fields } from "../value.ts";

type Prompt = Extract<DirectEvent, { kind: "approval" | "question" }>;
const invalid = (): never => {
  throw new DirectError({ reason: "request" });
};
const describe = (value: unknown) =>
  JSON.stringify(value, (_key, v: unknown) => (typeof v === "bigint" ? v.toString() : v), 2);

function choices(property: Fields): string[] {
  return property.type === "boolean" ? ["true", "false"] : strings(property.enum);
}

function question(id: string, params: Fields): Prompt | undefined {
  const schema = fields(params.requested_schema);
  const required = new Set(strings(schema.required));
  const questions = [];
  for (const [key, raw] of Object.entries(fields(schema.properties))) {
    const p = fields(raw);
    if (
      !string(key) ||
      key.trim() !== key ||
      !["string", "number", "integer", "boolean"].includes(String(p.type)) ||
      p.format === "password" ||
      p.writeOnly === true ||
      (p.enum != null && (!Array.isArray(p.enum) || p.enum.length !== strings(p.enum).length))
    )
      return;
    const hint = string(p.description) ?? string(p.title) ?? key;
    const values = choices(p);
    questions.push({
      id: key,
      question: [string(params.message), hint].filter(Boolean).join(" · "),
      options: values.map((label) => ({ label, description: hint })),
      required: required.has(key),
      allowCustomAnswer: values.length === 0,
    });
  }
  if (questions.length) return { kind: "question", id, questions };
}
function prompt(id: string, change: Fields): Prompt | undefined {
  const params = fields(change.params);
  const classic = change.request === "classic.PermissionRequest";
  if (change.request === "Elicitation" && params.mode !== "url") return question(id, params);
  if (!classic && change.request !== "tool.check") return;
  const tool = string(classic ? params.tool_name : params.tool);
  if (!tool) return;
  const args = fields(classic ? params.tool_input : params.input);
  return {
    kind: "approval",
    id,
    title: tool,
    description: [string(fields(params.verdict).reason), describe(args)].filter(Boolean).join("\n"),
    options: [
      { id: "allow", action: "accept", label: "Allow once" },
      { id: "deny", action: "decline", label: "Decline" },
    ],
  };
}

function formValue(p: Fields, raw: unknown) {
  const value = Array.isArray(raw) && raw.length === 1 ? raw[0] : raw;
  if (typeof value !== "string") return invalid();
  const candidates = choices(p);
  if (candidates.length && !candidates.includes(value)) return invalid();
  if (p.type === "boolean") return value === "true";
  if (p.type === "string") return value;
  if (!value.trim() || !Number.isFinite(Number(value))) return invalid();
  if (p.type === "integer" && !Number.isSafeInteger(Number(value))) return invalid();
  return Number(value);
}

function response(
  change: Fields,
  decision?: ProviderApprovalDecision,
  answers?: ProviderUserInputAnswers,
) {
  const params = fields(change.params);
  if (change.request === "Elicitation") {
    if (decision === "decline" || decision === "cancel") return { action: decision };
    if (!answers) return invalid();
    const schema = fields(params.requested_schema);
    const content: Record<string, unknown> = Object.create(null);
    for (const [key, raw] of Object.entries(fields(schema.properties))) {
      if (
        !Object.hasOwn(answers, key) ||
        answers[key] === "" ||
        (Array.isArray(answers[key]) && !answers[key].length)
      ) {
        if (strings(schema.required).includes(key)) return invalid();
        continue;
      }
      content[key] = formValue(fields(raw), answers[key]);
    }
    return { action: "accept", content };
  }
  if (decision !== "accept" && decision !== "decline" && decision !== "cancel") return invalid();
  const behavior = decision === "accept" ? "allow" : "deny";
  if (change.request === "tool.check") return { decision: behavior };
  return {
    decision: {
      behavior,
      ...(decision === "cancel" ? { interrupt: true } : {}),
      ...(behavior === "allow" && params.tool_name === "ExitPlanMode"
        ? { updatedInput: params.tool_input }
        : {}),
    },
  };
}

export class RemotePrompts {
  private readonly pending = new Map<string, Fields>();
  private readonly seen = new Set<string>();
  private readonly sending = new Set<string>();
  receive(change: Fields, emit: (event: DirectEvent) => void) {
    if ((change.kind !== "request" && change.kind !== "resolved") || change.id == null) return;
    const id =
      "remote-" + NodeCrypto.createHash("sha256").update(describe(change.id)).digest("hex");
    if (change.kind === "resolved") {
      this.seen.add(id);
      if (this.pending.delete(id) && !this.sending.has(id)) emit({ kind: "settled", id });
      return;
    }
    if (this.seen.has(id)) return;
    this.seen.add(id);
    const event = prompt(id, change);
    if (!event)
      return emit({ kind: "notice", text: "Continue this request in the full remote workbench." });
    this.pending.set(id, change);
    emit(event);
  }
  async answer(
    id: string,
    decision: ProviderApprovalDecision | undefined,
    answers: ProviderUserInputAnswers | undefined,
    send: (control: Fields) => Promise<void>,
  ) {
    const change = this.pending.get(id);
    if (!change || this.sending.has(id)) throw new DirectError({ reason: "missing" });
    const answer = response(change, decision, answers);
    this.sending.add(id);
    try {
      await send({ do: "answer", request: change.id, answer });
      this.pending.delete(id);
    } finally {
      this.sending.delete(id);
    }
  }
}
