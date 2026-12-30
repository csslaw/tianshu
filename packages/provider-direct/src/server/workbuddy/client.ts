// @effect-diagnostics nodeBuiltinImport:off globalTimers:off -- Runs WorkBuddy's bundled CodeBuddy CLI over NDJSON stream-json without ACP.
import * as NodeChildProcess from "node:child_process";
import * as NodeReadline from "node:readline";
import type { DirectClient, DirectEvent, NativeTurn } from "../client.ts";
import { DirectError, fields, rawString, string } from "../value.ts";
import {
  listWorkbuddySessions,
  readWorkbuddyCatalog,
  readWorkbuddyHistory,
  resolveWorkbuddyEntry,
  resolveWorkbuddyNode,
  workbuddyConfigDir,
  workbuddyEnv,
  type WorkbuddyOptions,
} from "./profile.ts";

const VALID_MODES = new Set([
  "acceptEdits",
  "bypassPermissions",
  "default",
  "plan",
  "dontAsk",
  "auto",
]);

export function buildWorkbuddyArgs(entry: string, input: NativeTurn): string[] {
  const args = [entry, "--print", "--output-format", "stream-json", "--include-partial-messages"];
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
  if (input.runtimeMode === "full-access") {
    args.push("--permission-mode", "bypassPermissions", "-y");
  } else {
    const mode = string(
      input.message.selection.options?.find((option) => option.id === "mode")?.value,
    );
    args.push("--permission-mode", mode && VALID_MODES.has(mode) ? mode : "auto");
  }
  if (input.sessionId) {
    args.push("--resume", input.sessionId);
  }
  if (input.outputSchema) {
    args.push("--json-schema", JSON.stringify(input.outputSchema));
  }
  return args;
}

function serializeToolOutput(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (value === undefined || value === null) return undefined;
  if (Array.isArray(value)) {
    const texts = value
      .map((item) => {
        const obj = fields(item);
        return string(obj.text);
      })
      .filter((item): item is string => !!item);
    if (texts.length > 0) return texts.join("\n");
  }
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

export function createWorkbuddyEventMapper(emit: (event: DirectEvent) => void) {
  let boundId: string | undefined;
  let started = false;
  let ended = false;
  let emittedAssistant = false;
  let activeMessageId = "msg";
  const blockKindByKey = new Map<string, "assistant" | "reasoning">();
  const textByBlock = new Map<string, string>();
  const tools = new Map<string, { name: string; input?: unknown }>();

  return {
    get ended() {
      return ended;
    },
    handle(raw: unknown) {
      const packet = fields(raw);
      const type = string(packet.type);
      if (!type || ended) return;

      const sessionId = string(packet.session_id);
      if (sessionId && sessionId !== boundId) {
        boundId = sessionId;
        emit({ kind: "bound", id: sessionId });
      }

      if (type === "system") {
        const subtype = string(packet.subtype);
        if (subtype === "init" && !started) {
          started = true;
          emit({ kind: "started", id: string(packet.uuid) ?? sessionId ?? "turn" });
          return;
        }
        if (subtype === "usage_update") {
          const meta = fields(packet._meta);
          const used = meta["codebuddy.ai/contextUsed"];
          if (typeof used === "number" && Number.isFinite(used)) {
            emit({ kind: "context", used });
          }
        }
        return;
      }

      if (type === "stream_event") {
        const ev = fields(packet.event);
        const evType = string(ev.type);
        const msgId = string(packet._messageId) ?? activeMessageId;
        activeMessageId = msgId;
        if (evType === "content_block_start") {
          const index = typeof ev.index === "number" ? ev.index : 0;
          const block = fields(ev.content_block);
          const blockType = string(block.type);
          const key = `${msgId}:${index}`;
          if (blockType === "thinking") blockKindByKey.set(key, "reasoning");
          else if (blockType === "text") blockKindByKey.set(key, "assistant");
          return;
        }
        if (evType === "content_block_delta") {
          const index = typeof ev.index === "number" ? ev.index : 0;
          const key = `${msgId}:${index}`;
          const delta = fields(ev.delta);
          const deltaType = string(delta.type);
          if (deltaType === "text_delta") {
            const chunk = rawString(delta.text);
            if (chunk) {
              const next = (textByBlock.get(key) ?? "") + chunk;
              textByBlock.set(key, next);
              blockKindByKey.set(key, "assistant");
              emittedAssistant = true;
              emit({ kind: "assistant", id: key, text: next, partial: true });
            }
          } else if (deltaType === "thinking_delta") {
            const chunk = rawString(delta.thinking);
            if (chunk) {
              const next = (textByBlock.get(key) ?? "") + chunk;
              textByBlock.set(key, next);
              blockKindByKey.set(key, "reasoning");
              emit({ kind: "reasoning", id: key, text: next, partial: true });
            }
          }
          return;
        }
        if (evType === "content_block_stop") {
          const index = typeof ev.index === "number" ? ev.index : 0;
          const key = `${msgId}:${index}`;
          const kind = blockKindByKey.get(key);
          const acc = textByBlock.get(key);
          if (kind && acc) {
            emit({ kind, id: key, text: acc, partial: false });
          }
        }
        return;
      }

      if (type === "assistant") {
        const msg = fields(packet.message);
        const msgId = string(msg.id) ?? string(packet.uuid) ?? activeMessageId;
        const content = Array.isArray(msg.content) ? msg.content : [];
        for (let i = 0; i < content.length; i += 1) {
          const block = fields(content[i]);
          const blockType = string(block.type);
          if (blockType === "tool_use") {
            const toolId = string(block.id) ?? `${msgId}:tool:${i}`;
            const name = string(block.name) ?? "tool";
            tools.set(toolId, {
              name,
              ...(block.input !== undefined ? { input: block.input } : {}),
            });
            emit({
              kind: "tool",
              id: toolId,
              name,
              ...(block.input !== undefined ? { input: block.input } : {}),
              status: "running",
            });
          } else if (blockType === "thinking") {
            const text = rawString(block.thinking);
            if (text) {
              const key = `${msgId}:${i}`;
              textByBlock.set(key, text);
              emit({ kind: "reasoning", id: key, text, partial: false });
            }
          } else if (blockType === "text") {
            const text = rawString(block.text);
            if (text) {
              const key = `${msgId}:${i}`;
              textByBlock.set(key, text);
              emittedAssistant = true;
              emit({ kind: "assistant", id: key, text, partial: false });
            }
          }
        }
        return;
      }

      if (type === "user") {
        const msg = fields(packet.message);
        const content = Array.isArray(msg.content) ? msg.content : [];
        for (const rawBlock of content) {
          const block = fields(rawBlock);
          if (string(block.type) !== "tool_result") continue;
          const toolId = string(block.tool_use_id);
          if (!toolId) continue;
          const prev = tools.get(toolId);
          const output = serializeToolOutput(block.content);
          emit({
            kind: "tool",
            id: toolId,
            name: prev?.name ?? "tool",
            ...(prev?.input !== undefined ? { input: prev.input } : {}),
            ...(output !== undefined ? { output } : {}),
            status: block.is_error === true ? "failed" : "completed",
          });
        }
        return;
      }

      if (type === "result") {
        const isError = packet.is_error === true;
        const resultText = rawString(packet.result);
        const errors = Array.isArray(packet.errors)
          ? packet.errors.filter(
              (item): item is string => typeof item === "string" && item.trim().length > 0,
            )
          : [];
        if (!isError && !emittedAssistant && resultText) {
          emittedAssistant = true;
          emit({ kind: "assistant", id: "result", text: resultText, partial: false });
        }
        ended = true;
        const reason = errors[0] ?? (isError && resultText ? resultText : undefined);
        emit({
          kind: "end",
          status: isError ? "failed" : "completed",
          ...(reason ? { reason } : {}),
        });
      }
    },
  };
}

export function workbuddyClient(options: WorkbuddyOptions): DirectClient {
  const configDir = workbuddyConfigDir(options);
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
      const entry = resolveWorkbuddyEntry(options);
      if (!entry) throw new DirectError({ reason: "offline" });
      return readWorkbuddyCatalog(options, entry, configDir, signal);
    },
    async list(cwd) {
      return listWorkbuddySessions(configDir, cwd);
    },
    async history(id, cwd) {
      return readWorkbuddyHistory(configDir, id, cwd);
    },
    async run(input) {
      if (active) throw new DirectError({ reason: "busy" });
      const entry = resolveWorkbuddyEntry(options);
      if (!entry) throw new DirectError({ reason: "offline" });
      stopRequested = false;
      const node = resolveWorkbuddyNode(options.env, options.platform);
      const args = buildWorkbuddyArgs(entry, input);
      const mapper = createWorkbuddyEventMapper(input.emit);
      let stderr = "";
      const child = NodeChildProcess.spawn(node.command, args, {
        cwd: input.cwd,
        env: workbuddyEnv(options.env, configDir, node.electronAsNode),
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
        input.signal.removeEventListener("abort", onAbort);
        rl.close();
        if (active === child) active = undefined;
      }
    },
    async interrupt() {
      await stop();
    },
  };
}
