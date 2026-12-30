// @effect-diagnostics nodeBuiltinImport:off globalTimers:off -- Runs the local agy CLI directly over NDJSON stream-json without ACP.
import * as NodeChildProcess from "node:child_process";
import * as NodeReadline from "node:readline";
import type { DirectClient, DirectEvent, NativeTurn } from "../client.ts";
import { DirectError, fields, rawString, string } from "../value.ts";
import {
  parseAgyConversations,
  parseAgyModels,
  readAgySkills,
  readAgyUsage,
  readAgyVersion,
  resolveAgyBinary,
  runAgyCommand,
  type AgyOptions,
} from "./profile.ts";

// Preserves the hidden warning-error hardening from bridges/agy-acp-skills.py (45be322855).
const AGY_WARNING_ERROR_PATTERNS = [
  /failed to construct executor:/iu,
  /agent executor error:/iu,
  /unknown model key MODEL_PLACEHOLDER_/iu,
  /Individual quota reached/iu,
  /Third-party quota reached/iu,
  /There was a network issue connecting to the server/iu,
  /Verification Required/iu,
  /^[A-Z][A-Z0-9_]+ \(code \d{3}\):/u,
];

export function extractAgyWarningError(text: string): string | null {
  const trimmed = text.trim();
  if (!trimmed.startsWith("⚠")) return null;
  const body = trimmed.replace(/^⚠+/u, "").trim();
  if (!body) return null;
  for (const pattern of AGY_WARNING_ERROR_PATTERNS) {
    if (pattern.test(body)) return body;
  }
  return null;
}

const AGY_EFFORTS = new Set(["none", "low", "medium", "high", "xhigh", "max"]);

export function buildAgyArgs(input: NativeTurn): string[] {
  const args = ["--output-format", "stream-json"];
  const model = input.message.selection.model;
  if (model && model !== "default") {
    args.push("--model", model);
  }
  const effort = string(
    input.message.selection.options?.find((option) =>
      ["effort", "reasoningEffort", "reasoningLevel", "thought_level"].includes(option.id),
    )?.value,
  );
  if (effort && AGY_EFFORTS.has(effort)) {
    args.push("--effort", effort);
  }
  const mode = string(
    input.message.selection.options?.find((option) => option.id === "mode")?.value,
  );
  if (mode && ["accept-edits", "auto", "plan"].includes(mode)) {
    args.push("--mode", mode);
  }
  if (input.runtimeMode === "full-access") {
    args.push("--dangerously-skip-permissions");
  }
  if (input.sessionId) {
    args.push("--conversation", input.sessionId);
  }
  if (input.outputSchema) {
    args.push("--json-schema", JSON.stringify(input.outputSchema));
  }
  args.push(`--print=${input.message.text}`);
  return args;
}

export function createAgyEventMapper(emit: (event: DirectEvent) => void) {
  let boundId: string | undefined;
  let started = false;
  let streamedAssistant = false;
  let ended = false;
  const assistantChunks: string[] = [];
  const textByStep = new Map<string, string>();
  const tools = new Map<string, { name: string; input?: unknown }>();

  return {
    get ended() {
      return ended;
    },
    handle(raw: unknown) {
      const packet = fields(raw);
      const event = string(packet.event);
      if (!event || ended) return;

      if (event === "init") {
        const id = string(packet.conversation_id);
        if (id && id !== boundId) {
          boundId = id;
          emit({ kind: "bound", id });
        }
        if (!started) {
          started = true;
          emit({ kind: "started", id: id ?? "turn" });
        }
        return;
      }

      if (event === "step_update") {
        const step = fields(packet.step_update);
        const convId = string(step.conversation_id);
        if (convId && convId !== boundId) {
          boundId = convId;
          emit({ kind: "bound", id: convId });
        }
        const index = typeof step.step_index === "number" ? String(step.step_index) : "0";
        const stepType = string(step.step_type);
        const state = string(step.state);
        const done = state === "DONE";
        const failed = state === "ERROR";
        if (stepType === "agent_response") {
          const itemId = `step:${index}`;
          const key = `assistant:${itemId}`;
          const delta = rawString(step.text_delta);
          if (delta) {
            streamedAssistant = true;
            assistantChunks.push(delta);
            const next = (textByStep.get(key) ?? "") + delta;
            textByStep.set(key, next);
            emit({ kind: "assistant", id: itemId, text: next, partial: !done });
          } else if (done && textByStep.has(key)) {
            emit({ kind: "assistant", id: itemId, text: textByStep.get(key)!, partial: false });
          }
          return;
        }
        if (stepType === "thinking" || stepType === "reasoning") {
          const itemId = `step:${index}`;
          const key = `reasoning:${itemId}`;
          const delta = rawString(step.thinking_delta) ?? rawString(step.text_delta);
          if (delta) {
            const next = (textByStep.get(key) ?? "") + delta;
            textByStep.set(key, next);
            emit({ kind: "reasoning", id: itemId, text: next, partial: !done });
          } else if (done && textByStep.has(key)) {
            emit({ kind: "reasoning", id: itemId, text: textByStep.get(key)!, partial: false });
          }
          return;
        }
        const toolName = string(step.tool_name);
        if (toolName || stepType === "tool_call" || stepType === "tool_use") {
          const itemId = `step:${index}`;
          const info = fields(step.tool_info);
          const prev = tools.get(itemId);
          const name = toolName ?? string(info.name) ?? prev?.name ?? "tool";
          const nextInput = step.tool_input ?? info.input ?? info.args;
          const input = nextInput !== undefined ? nextInput : prev?.input;
          tools.set(itemId, { name, ...(input !== undefined ? { input } : {}) });
          const outputRaw = step.tool_output ?? info.output ?? info.result;
          const output =
            typeof outputRaw === "string"
              ? outputRaw
              : outputRaw !== undefined
                ? JSON.stringify(outputRaw)
                : undefined;
          emit({
            kind: "tool",
            id: itemId,
            name,
            ...(input !== undefined ? { input } : {}),
            ...(output !== undefined ? { output } : {}),
            status: failed ? "failed" : done ? "completed" : "running",
          });
        }
        return;
      }

      if (event === "result") {
        const result = fields(packet.result);
        const convId = string(result.conversation_id);
        if (convId && convId !== boundId) {
          boundId = convId;
          emit({ kind: "bound", id: convId });
        }
        const status = string(result.status);
        const response = rawString(result.response) ?? "";
        const errorText = string(result.error);
        const warningError = extractAgyWarningError(response || assistantChunks.join(""));
        ended = true;
        if (status === "ERROR" || errorText || warningError) {
          emit({
            kind: "end",
            status: string(result.finished_reason) === "interrupted" ? "interrupted" : "failed",
            reason:
              warningError ?? errorText ?? (response.trim() || "Antigravity returned an error."),
          });
          return;
        }
        if (!streamedAssistant && response) {
          emit({ kind: "assistant", id: "result", text: response, partial: false });
        }
        emit({ kind: "end", status: "completed" });
      }
    },
  };
}

export function agyClient(options: AgyOptions): DirectClient {
  const binary = resolveAgyBinary(options);
  let active: NodeChildProcess.ChildProcess | undefined;
  let stopRequested = false;

  const stop = async () => {
    stopRequested = true;
    const child = active;
    if (!child || child.exitCode !== null) return;
    child.kill("SIGTERM");
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        if (child.exitCode === null) child.kill("SIGKILL");
        resolve();
      }, 3000);
      timer.unref?.();
      child.once("exit", () => {
        clearTimeout(timer);
        resolve();
      });
    });
  };

  return {
    async catalog(signal) {
      const [version, modelsOut, skills] = await Promise.all([
        readAgyVersion(binary, options.env, signal),
        runAgyCommand(binary, ["models"], options.env, signal, 45_000),
        readAgySkills(options.home),
      ]);
      const models = parseAgyModels(modelsOut);
      if (!models.length) {
        throw new DirectError({ reason: "model" });
      }
      return {
        ...(version ? { version } : {}),
        models,
        skills,
        modes: [
          { id: "auto", label: "Auto", isDefault: true },
          { id: "accept-edits", label: "Accept edits" },
          { id: "plan", label: "Plan" },
        ],
      };
    },
    async usage(signal) {
      return readAgyUsage(binary, options.env, signal);
    },
    async list(cwd, signal) {
      const stdout = await runAgyCommand(
        binary,
        ["conversations", "list", "--limit", "0"],
        options.env,
        signal,
      );
      return parseAgyConversations(stdout, cwd);
    },
    async history() {
      return [];
    },
    async run(input) {
      if (active) throw new DirectError({ reason: "busy" });
      stopRequested = false;
      const args = buildAgyArgs(input);
      const mapper = createAgyEventMapper(input.emit);
      let stderr = "";
      const child = NodeChildProcess.spawn(binary, args, {
        cwd: input.cwd,
        env: options.env,
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      });
      active = child;
      const onAbort = () => {
        stopRequested = true;
        if (child.exitCode === null) child.kill("SIGTERM");
      };
      input.signal.addEventListener("abort", onAbort, { once: true });
      child.stderr?.setEncoding("utf8");
      child.stderr?.on("data", (chunk: string) => {
        if (stderr.length < 4096) stderr += chunk;
      });
      const rl = NodeReadline.createInterface({ input: child.stdout! });
      try {
        const exited = new Promise<number | null>((resolve, reject) => {
          child.once("error", reject);
          child.once("close", (code) => resolve(code));
        });
        for await (const line of rl) {
          const trimmed = line.trim();
          if (!trimmed.startsWith("{")) continue;
          try {
            mapper.handle(JSON.parse(trimmed));
          } catch {
            // Ignore non-JSON diagnostic lines on stdout.
          }
        }
        const code = await exited;
        if (!mapper.ended) {
          input.emit({
            kind: "end",
            status: stopRequested ? "interrupted" : code === 0 ? "completed" : "failed",
            ...(code !== 0 && stderr.trim() ? { reason: stderr.trim().slice(0, 500) } : {}),
          });
        }
      } finally {
        rl.close();
        input.signal.removeEventListener("abort", onAbort);
        if (active === child) active = undefined;
      }
    },
    interrupt: stop,
    dispose: () => {
      if (active && active.exitCode === null) active.kill("SIGTERM");
    },
  };
}
