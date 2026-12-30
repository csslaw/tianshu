// @effect-diagnostics nodeBuiltinImport:off globalTimers:off -- Runs the local mcode CLI directly over NDJSON stream-json without ACP.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeReadline from "node:readline";
import type { DirectClient, DirectEvent, NativeTurn } from "../client.ts";
import { DirectError, fields, rawString, string } from "../value.ts";
import {
  listMcodeSessions,
  mcodeConfigDir,
  mcodeEnv,
  parseMcodeConfig,
  readMcodeSkills,
  readMcodeVersion,
  resolveMcodeBinary,
  type McodeOptions,
} from "./profile.ts";

export function buildMcodeArgs(input: NativeTurn): string[] {
  const args = [
    "exec",
    "--output-format",
    "stream-json",
    "--cwd",
    input.cwd,
    "--input",
    "-",
    "--input-format",
    "text",
    "--permission",
    input.runtimeMode === "full-access" ? "full" : "smart",
  ];
  const model = input.message.selection.model;
  if (model && model !== "default") {
    args.push("--model", model);
  }
  const effort = string(
    input.message.selection.options?.find((option) =>
      ["effort", "reasoningEffort", "reasoningLevel", "thought_level"].includes(option.id),
    )?.value,
  );
  if (effort) {
    args.push("--effort", effort);
  }
  if (input.sessionId) {
    args.push("--session", input.sessionId);
  }
  for (const file of input.message.files) {
    if (file.path) args.push("--file", file.path);
  }
  if (input.outputSchema) {
    args.push("--output-schema", JSON.stringify(input.outputSchema));
  }
  return args;
}

export function createMcodeEventMapper(emit: (event: DirectEvent) => void) {
  let boundId: string | undefined;
  let startedTurnId: string | undefined;
  let ended = false;
  const textByItem = new Map<string, string>();
  const tools = new Map<string, { name: string; input?: unknown }>();

  const emitUsage = (rawUsage: unknown) => {
    const usage = fields(rawUsage);
    const used =
      typeof usage.totalTokens === "number" && usage.totalTokens > 0
        ? usage.totalTokens
        : typeof usage.contextTokens === "number" && usage.contextTokens > 0
          ? usage.contextTokens
          : typeof usage.inputTokens === "number" && usage.inputTokens > 0
            ? usage.inputTokens
            : undefined;
    if (used !== undefined) emit({ kind: "context", used });
  };

  return {
    get ended() {
      return ended;
    },
    handle(raw: unknown) {
      const event = fields(raw);
      const type = string(event.type);
      if (!type || ended) return;

      const sessionId = string(event.sessionId);
      if (sessionId && sessionId !== boundId) {
        boundId = sessionId;
        emit({ kind: "bound", id: sessionId });
      }
      if (type === "turn.started") {
        const turnId = string(event.turnId) ?? "turn";
        if (turnId !== startedTurnId) {
          startedTurnId = turnId;
          emit({ kind: "started", id: turnId });
        }
        return;
      }
      if (type === "item.started" || type === "item.updated" || type === "item.completed") {
        const item = fields(event.item);
        const id = string(item.id);
        const itemType = string(item.type);
        if (!id || !itemType) return;
        const completed = type === "item.completed";
        if (itemType === "reasoning" || itemType === "agent_message") {
          const kind = itemType === "reasoning" ? "reasoning" : "assistant";
          const delta = rawString(item.contentDelta);
          const full = rawString(item.content);
          if (delta) {
            const next = (textByItem.get(id) ?? "") + delta;
            textByItem.set(id, next);
            emit({ kind, id, text: completed && full ? full : next, partial: !completed });
            if (completed && full) textByItem.set(id, full);
          } else if (completed) {
            const finalText = full ?? textByItem.get(id);
            if (finalText) {
              textByItem.set(id, finalText);
              emit({ kind, id, text: finalText, partial: false });
            }
          } else if (full) {
            textByItem.set(id, full);
            emit({ kind, id, text: full, partial: true });
          }
          return;
        }
        if (itemType === "tool_call") {
          const call = fields(item.toolCall);
          const prev = tools.get(id);
          const name =
            string(call.name) ??
            string(call.toolName) ??
            string(fields(call.function).name) ??
            prev?.name ??
            "tool";
          const nextInput = call.input ?? call.arguments ?? call.args;
          const input = nextInput !== undefined ? nextInput : prev?.input;
          tools.set(id, { name, ...(input !== undefined ? { input } : {}) });
          const outputRaw = call.output ?? call.result;
          const output =
            typeof outputRaw === "string"
              ? outputRaw
              : outputRaw !== undefined
                ? JSON.stringify(outputRaw)
                : undefined;
          emit({
            kind: "tool",
            id,
            name,
            ...(input !== undefined ? { input } : {}),
            ...(output !== undefined ? { output } : {}),
            status: completed ? (call.error ? "failed" : "completed") : "running",
          });
        }
        return;
      }
      if (type === "turn.completed") {
        emitUsage(event.usage ?? fields(event.result).usage);
        return;
      }
      if (type === "turn.failed") {
        const err = fields(event.error);
        const status = string(event.status) === "cancelled" ? "interrupted" : "failed";
        ended = true;
        emit({
          kind: "end",
          status,
          ...(string(err.message) ? { reason: string(err.message)! } : {}),
        });
        return;
      }
      if (type === "exec.completed") {
        const result = fields(event.result);
        emitUsage(result.usage ?? event.usage);
        const rawStatus = string(result.status);
        const err = fields(result.error);
        ended = true;
        emit({
          kind: "end",
          status:
            rawStatus === "succeeded"
              ? "completed"
              : rawStatus === "cancelled"
                ? "interrupted"
                : "failed",
          ...(string(err.message) ? { reason: string(err.message)! } : {}),
        });
      }
    },
  };
}

export function mcodeClient(options: McodeOptions): DirectClient {
  const binary = resolveMcodeBinary(options);
  const configDir = mcodeConfigDir(options);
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
      const configText = await NodeFSP.readFile(
        NodePath.join(configDir, "config.yaml"),
        "utf8",
      ).catch(() => "");
      const parsed = configText ? parseMcodeConfig(configText) : { models: [] };
      const skills = await readMcodeSkills(configDir);
      const version = await readMcodeVersion(binary, options.env, signal);
      if (!version) throw new DirectError({ reason: "offline" });
      return {
        models: parsed.models,
        skills,
        version,
      };
    },
    async list(cwd) {
      return listMcodeSessions(configDir, cwd);
    },
    async history() {
      return [];
    },
    async run(input) {
      if (active) throw new DirectError({ reason: "busy" });
      stopRequested = false;
      const args = buildMcodeArgs(input);
      const mapper = createMcodeEventMapper(input.emit);
      let stderr = "";
      const child = NodeChildProcess.spawn(binary, args, {
        cwd: input.cwd,
        env: mcodeEnv(options.env),
        stdio: ["pipe", "pipe", "pipe"],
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
      child.stdin?.end(input.message.text, "utf8");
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
