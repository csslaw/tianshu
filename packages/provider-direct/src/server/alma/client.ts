// @effect-diagnostics globalTimers:off -- Manages WebSocket timeout when connecting to local Alma server.
import type { ServerProvider } from "@t3tools/contracts";
import { fetch, WebSocket } from "undici";
import type {
  DirectCatalog,
  DirectClient,
  DirectEntry,
  DirectEvent,
  DirectMessage,
  DirectModel,
  HistoricalLine,
  NativeTurn,
} from "../client.ts";
import { DirectError, fields, rawString, rows, string } from "../value.ts";
import { AlmaHost, type AlmaOptions } from "./host.ts";

const ALMA_EFFORTS = ["off", "low", "medium", "high", "xhigh", "max"] as const;

function normalizePath(value: string): string {
  return value.replace(/[\\/]+$/u, "");
}

function toWsOrigin(httpOrigin: string): string {
  const url = new URL(httpOrigin);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  return url.origin;
}

function extractPartsText(parts: unknown): { text: string; reasoning: string } {
  const texts: string[] = [];
  const thoughts: string[] = [];
  if (Array.isArray(parts)) {
    for (const raw of parts) {
      const part = fields(raw);
      const type = string(part.type);
      if (type === "text") {
        const value = rawString(part.text);
        if (value) texts.push(value);
      } else if (type === "reasoning") {
        const value = rawString(part.text);
        if (value) thoughts.push(value);
      }
    }
  }
  return { text: texts.join(""), reasoning: thoughts.join("") };
}

function serializeOutput(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (value === undefined || value === null) return undefined;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

export function parseAlmaCatalog(
  modelsPayload: unknown,
  settingsPayload: unknown,
  skillsPayload: unknown,
  version?: string,
): DirectCatalog {
  const settings = fields(settingsPayload);
  const defaultModel = string(fields(settings.chat).defaultModel);
  const rawModels = rows(fields(modelsPayload).data ?? modelsPayload);
  const seen = new Set<string>();
  const models: DirectModel[] = [];
  for (const item of rawModels) {
    const providerId = string(item.providerId);
    const id = string(item.id);
    if (!id) continue;
    const slug = providerId && !id.includes(":") ? `${providerId}:${id}` : id;
    if (seen.has(slug)) continue;
    seen.add(slug);
    const providerName = string(item.providerName);
    const name = string(item.name) ?? id;
    const label = providerName ? `${name} · ${providerName}` : name;
    const caps = fields(item.capabilities);
    const contextWindow =
      typeof caps.contextWindow === "number" && caps.contextWindow > 0
        ? Math.floor(caps.contextWindow)
        : undefined;
    const reasoningLevels = Array.isArray(caps.reasoningLevels)
      ? caps.reasoningLevels.filter((v): v is string => typeof v === "string" && v.length > 0)
      : [];
    const efforts = reasoningLevels.length > 0 ? reasoningLevels : [...ALMA_EFFORTS];
    models.push({
      id: slug,
      label,
      ...(slug === defaultModel ? { isDefault: true } : {}),
      ...(contextWindow ? { contextWindow } : {}),
      efforts,
      defaultEffort: efforts.includes("medium") ? "medium" : efforts[0]!,
    });
  }
  if (!models.some((m) => m.isDefault) && models.length > 0) {
    models[0] = { ...models[0]!, isDefault: true };
  }
  const skills: Array<ServerProvider["skills"][number]> = [];
  for (const item of rows(fields(skillsPayload).skills ?? skillsPayload)) {
    const name = string(item.name)?.replace(/^\$+/u, "").trim();
    if (!name) continue;
    const description = string(item.description)?.trim();
    const path =
      string(item.path)?.trim() ??
      string(item.filePath)?.trim() ??
      `alma://skills/${encodeURIComponent(name)}`;
    const enabled = typeof item.enabled === "boolean" ? item.enabled : true;
    skills.push({
      name,
      path,
      enabled,
      ...(description ? { description } : {}),
    });
  }
  return {
    ...(version ? { version } : {}),
    models,
    skills: skills.toSorted((a, b) => a.name.localeCompare(b.name)),
    modes: [
      { id: "default", label: "Default", isDefault: true },
      { id: "readOnly", label: "Read-only" },
    ],
  };
}

export function createAlmaEventMapper(threadId: string, emit: (event: DirectEvent) => void) {
  let ended = false;
  let streamedAssistant = false;
  const partCounts = new Map<string, number>();
  const partMeta = new Map<
    string,
    {
      type: string;
      toolCallId?: string | undefined;
      name?: string | undefined;
      input?: unknown;
      text: string;
      output: string;
    }
  >();

  const registerPart = (messageId: string, index: number, part: Record<string, unknown>) => {
    partCounts.set(messageId, Math.max(partCounts.get(messageId) ?? 0, index + 1));
    const key = `${messageId}:${index}`;
    if (partMeta.has(key)) return;
    const partType = string(part.type) ?? "";
    const toolCallId = string(part.toolCallId);
    const toolName = partType.startsWith("tool-")
      ? partType.slice("tool-".length)
      : string(part.toolName);
    const initialText = rawString(part.text) ?? "";
    partMeta.set(key, {
      type: partType,
      toolCallId,
      name: toolName,
      ...(part.input !== undefined ? { input: part.input } : {}),
      text: initialText,
      output: "",
    });
    const isSubagentPart = Boolean(string(part.parentToolCallId));
    if (partType === "reasoning") {
      if (initialText && !isSubagentPart) {
        emit({
          kind: "reasoning",
          id: key,
          text: initialText,
          partial: part.state === "streaming",
        });
      }
    } else if (partType === "text" || partType === "output_text") {
      if (initialText && !isSubagentPart) {
        streamedAssistant = true;
        emit({
          kind: "assistant",
          id: key,
          text: initialText,
          partial: part.state === "streaming",
        });
      }
    } else if (partType.startsWith("tool-")) {
      emit({
        kind: "tool",
        id: toolCallId ?? key,
        name: toolName ?? "tool",
        ...(part.input !== undefined ? { input: part.input } : {}),
        status:
          part.state === "output-error"
            ? "failed"
            : part.state === "output-available"
              ? "completed"
              : "running",
      });
    }
  };

  return {
    get ended() {
      return ended;
    },
    get streamedAssistant() {
      return streamedAssistant;
    },
    handle(raw: unknown): "continue" | "completed" | "stopped" | "failed" {
      const msg = fields(raw);
      const type = string(msg.type);
      const data = fields(msg.data);
      if (!type || ended) return "continue";

      if (type === "message_added") {
        if (string(data.threadId) !== threadId) return "continue";
        if (string(data.parentToolCallId) || string(data.parent_tool_call_id)) return "continue";
        const inner = fields(data.message ?? data);
        if (string(inner.role) !== "assistant") return "continue";
        const messageId = string(data.id) ?? string(inner.id) ?? "msg";
        const parts = rows(inner.parts);
        for (let index = 0; index < parts.length; index += 1) {
          registerPart(messageId, index, parts[index]!);
        }
        return "continue";
      }

      if (type === "message_delta") {
        if (string(data.threadId) !== threadId) return "continue";
        const messageId = string(data.messageId) ?? "msg";
        for (const rawDelta of rows(data.deltas)) {
          const deltaType = string(rawDelta.type);
          const partIndex = typeof rawDelta.partIndex === "number" ? rawDelta.partIndex : undefined;
          if (deltaType === "part_add") {
            const nextIndex = partIndex ?? partCounts.get(messageId) ?? 0;
            registerPart(messageId, nextIndex, fields(rawDelta.part));
            continue;
          }
          if (deltaType === "text_append" && partIndex !== undefined) {
            const deltaText = rawString(rawDelta.text);
            if (!deltaText) continue;
            const key = `${messageId}:${partIndex}`;
            const existing = partMeta.get(key);
            const kind =
              string(rawDelta.partType) === "reasoning" || existing?.type === "reasoning"
                ? "reasoning"
                : "assistant";
            const meta = existing ?? {
              type: kind === "reasoning" ? "reasoning" : "text",
              text: "",
              output: "",
            };
            meta.text += deltaText;
            partMeta.set(key, meta);
            if (kind === "assistant") streamedAssistant = true;
            emit({ kind, id: key, text: meta.text, partial: true });
            continue;
          }
          if (deltaType === "text_done" && partIndex !== undefined) {
            const key = `${messageId}:${partIndex}`;
            const meta = partMeta.get(key);
            if (!meta?.text) continue;
            const kind =
              string(rawDelta.partType) === "reasoning" || meta.type === "reasoning"
                ? "reasoning"
                : "assistant";
            emit({ kind, id: key, text: meta.text, partial: false });
            continue;
          }
          if (deltaType === "tool_input_append" && partIndex !== undefined) {
            const inputKey = string(rawDelta.inputKey);
            const deltaText = rawString(rawDelta.text);
            if (!inputKey || !deltaText) continue;
            const key = `${messageId}:${partIndex}`;
            const meta = partMeta.get(key) ?? { type: "tool", text: "", output: "" };
            const toolCallId = string(rawDelta.toolCallId) ?? meta.toolCallId ?? key;
            meta.toolCallId = toolCallId;
            const currentInput = fields(meta.input);
            const previousValue =
              typeof currentInput[inputKey] === "string" ? currentInput[inputKey] : "";
            meta.input = { ...currentInput, [inputKey]: previousValue + deltaText };
            partMeta.set(key, meta);
            emit({
              kind: "tool",
              id: toolCallId,
              name: meta.name ?? "tool",
              input: meta.input,
              status: "running",
            });
            continue;
          }
          if (deltaType === "part_update" && partIndex !== undefined) {
            const key = `${messageId}:${partIndex}`;
            const meta = partMeta.get(key) ?? { type: "tool", text: "", output: "" };
            const updates = fields(rawDelta.updates);
            const toolCallId = string(rawDelta.toolCallId) ?? meta.toolCallId ?? key;
            meta.toolCallId = toolCallId;
            if (updates.input !== undefined) {
              meta.input = updates.input;
              partMeta.set(key, meta);
              emit({
                kind: "tool",
                id: toolCallId,
                name: meta.name ?? "tool",
                input: meta.input,
                status: "running",
              });
            }
            continue;
          }
          if (deltaType === "tool_output_set" && partIndex !== undefined) {
            const key = `${messageId}:${partIndex}`;
            const meta = partMeta.get(key);
            const toolCallId = meta?.toolCallId ?? key;
            const state = string(rawDelta.state);
            const input = rawDelta.input !== undefined ? rawDelta.input : meta?.input;
            if (meta && rawDelta.input !== undefined) meta.input = rawDelta.input;
            const output = serializeOutput(rawDelta.output ?? rawDelta.errorText);
            if (meta && output !== undefined) meta.output = output;
            emit({
              kind: "tool",
              id: toolCallId,
              name: meta?.name ?? "tool",
              ...(input !== undefined ? { input } : {}),
              ...(output !== undefined ? { output } : {}),
              status:
                state === "output-error"
                  ? "failed"
                  : state === "output-available"
                    ? "completed"
                    : "running",
            });
            continue;
          }
          if (deltaType === "tool_output_streaming" && partIndex !== undefined) {
            const key = `${messageId}:${partIndex}`;
            const meta = partMeta.get(key) ?? { type: "tool", text: "", output: "" };
            const toolCallId = string(rawDelta.toolCallId) ?? meta.toolCallId ?? key;
            const streamText = rawString(rawDelta.stream);
            if (streamText) {
              meta.output += streamText;
              partMeta.set(key, meta);
              emit({
                kind: "tool",
                id: toolCallId,
                name: meta.name ?? "tool",
                ...(meta.input !== undefined ? { input: meta.input } : {}),
                output: meta.output,
                status: "running",
              });
            }
          }
        }
        return "continue";
      }

      if (type === "context_usage_update" && string(data.threadId) === threadId) {
        const used = data.usedTokens ?? data.inputTokens ?? data.used;
        const limit = data.maxTokens ?? data.contextWindow ?? data.limit;
        if (typeof used === "number" && Number.isFinite(used)) {
          emit({
            kind: "context",
            used,
            ...(typeof limit === "number" && Number.isFinite(limit) ? { window: limit } : {}),
          });
        }
        return "continue";
      }

      if (type === "generation_completed" && string(data.threadId) === threadId) {
        ended = true;
        return "completed";
      }
      if (type === "generation_stopped" && string(data.threadId) === threadId) {
        ended = true;
        return "stopped";
      }
      if (type === "generation_error" && string(data.threadId) === threadId) {
        ended = true;
        emit({
          kind: "end",
          status: "failed",
          ...(string(data.error) ? { reason: string(data.error)! } : {}),
        });
        return "failed";
      }
      return "continue";
    },
  };
}

async function fetchJson(
  url: string,
  init?: Parameters<typeof fetch>[1],
  signal?: AbortSignal,
): Promise<unknown> {
  const response = await fetch(url, {
    ...init,
    ...(signal ? { signal } : {}),
  });
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new DirectError({ reason: response.status === 404 ? "missing" : "offline", cause: text });
  }
  return response.json();
}

function buildUserParts(message: DirectMessage) {
  const parts: Array<Record<string, unknown>> = [];
  if (message.text) parts.push({ type: "text", text: message.text });
  for (const file of message.files) {
    if (file.mime.startsWith("image/")) {
      parts.push({
        type: "file",
        mediaType: file.mime,
        filename: file.name,
        url: `data:${file.mime};base64,${Buffer.from(file.bytes).toString("base64")}`,
      });
    }
  }
  if (parts.length === 0) parts.push({ type: "text", text: "" });
  return parts;
}

export function almaClient(options: AlmaOptions, sharedHost?: AlmaHost): DirectClient {
  const host = sharedHost ?? new AlmaHost(options);
  let activeSocket: WebSocket | undefined;
  let activeThreadId: string | undefined;

  const ensureWorkspace = async (
    origin: string,
    cwd: string,
    signal: AbortSignal,
  ): Promise<string | undefined> => {
    const list = rows(
      await fetchJson(`${origin}/api/workspaces`, undefined, signal).catch(() => []),
    );
    const normalized = normalizePath(cwd);
    const hit = list.find((w) => {
      const p = string(w.path);
      return p && normalizePath(p) === normalized;
    });
    if (hit && string(hit.id)) return string(hit.id);
    const created = fields(
      await fetchJson(
        `${origin}/api/workspaces`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ path: cwd, name: cwd.split(/[\\/]/u).at(-1) || "Workspace" }),
        },
        signal,
      ).catch(() => ({})),
    );
    return string(created.id);
  };

  return {
    async catalog(signal) {
      const peer = await host.connect(signal);
      const [modelsPayload, settingsPayload, skillsPayload] = await Promise.all([
        fetchJson(`${peer.origin}/api/models`, undefined, signal),
        fetchJson(`${peer.origin}/api/settings`, undefined, signal).catch(() => ({})),
        fetchJson(`${peer.origin}/api/skills`, undefined, signal).catch(() => ({})),
      ]);
      return parseAlmaCatalog(modelsPayload, settingsPayload, skillsPayload, peer.version);
    },
    async list(cwd, signal) {
      const peer = await host.connect(signal);
      const [threadsRaw, workspacesRaw] = await Promise.all([
        fetchJson(`${peer.origin}/api/threads`, undefined, signal),
        fetchJson(`${peer.origin}/api/workspaces`, undefined, signal).catch(() => []),
      ]);
      const normalized = normalizePath(cwd);
      const workspaceIds = new Set(
        rows(workspacesRaw)
          .filter((w) => {
            const p = string(w.path);
            return p && normalizePath(p) === normalized;
          })
          .map((w) => string(w.id))
          .filter((id): id is string => !!id),
      );
      const entries: DirectEntry[] = [];
      for (const t of rows(threadsRaw)) {
        const id = string(t.id);
        const wsId = string(t.workspaceId);
        if (!id || !wsId || !workspaceIds.has(wsId)) continue;
        entries.push({
          sessionId: id,
          title: string(t.title) ?? id,
          cwd,
          ...(string(t.model) ? { model: string(t.model)! } : {}),
          ...(string(t.updatedAt) ? { updatedAt: string(t.updatedAt)! } : {}),
        });
      }
      return entries.toSorted((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""));
    },
    async history(id, _cwd, signal) {
      const peer = await host.connect(signal);
      const raw = await fetchJson(
        `${peer.origin}/api/threads/${encodeURIComponent(id)}/messages`,
        undefined,
        signal,
      ).catch(() => []);
      const lines: HistoricalLine[] = [];
      for (const item of rows(raw)) {
        const msg = fields(item.message ?? item);
        const role = string(msg.role);
        if (role !== "user" && role !== "assistant") continue;
        const msgId = string(item.id) ?? string(msg.id) ?? `${id}:${lines.length}`;
        const at = string(item.createdAt) ?? string(item.timestamp);
        const { text, reasoning } = extractPartsText(msg.parts);
        if (reasoning)
          lines.push({
            id: `${msgId}:r`,
            role: "reasoning",
            text: reasoning,
            ...(at ? { at } : {}),
          });
        if (text) lines.push({ id: msgId, role, text, ...(at ? { at } : {}) });
      }
      return lines;
    },
    async run(input: NativeTurn) {
      if (activeSocket) throw new DirectError({ reason: "busy" });
      const peer = await host.connect(input.signal);
      const model =
        input.message.selection.model && input.message.selection.model !== "default"
          ? input.message.selection.model
          : undefined;
      const effort = string(
        input.message.selection.options?.find((option) =>
          ["effort", "reasoningEffort", "reasoningLevel", "thought_level"].includes(option.id),
        )?.value,
      );
      const mode = string(
        input.message.selection.options?.find((option) => option.id === "mode")?.value,
      );
      let threadId = input.sessionId;
      if (!threadId) {
        const workspaceId = await ensureWorkspace(peer.origin, input.cwd, input.signal);
        const created = fields(
          await fetchJson(
            `${peer.origin}/api/threads`,
            {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                title: input.message.text.trim().slice(0, 60) || "New Chat",
                ...(model ? { model } : {}),
                ...(workspaceId ? { workspaceId } : {}),
                ...(effort ? { reasoningEffort: effort } : {}),
              }),
            },
            input.signal,
          ),
        );
        threadId = string(created.id);
        if (!threadId) throw new DirectError({ reason: "offline" });
      }
      input.emit({ kind: "bound", id: threadId });
      input.emit({ kind: "started", id: threadId });

      const wsUrl = `${toWsOrigin(peer.origin)}/ws/threads`;
      const socket = new WebSocket(wsUrl);
      activeSocket = socket;
      activeThreadId = threadId;
      const mapper = createAlmaEventMapper(threadId, input.emit);
      const done = Promise.withResolvers<"completed" | "stopped" | "failed">();
      let stopSent = false;

      const onAbort = () => {
        if (!stopSent && socket.readyState === WebSocket.OPEN) {
          stopSent = true;
          socket.send(JSON.stringify({ type: "stop_generation", data: { threadId } }));
        }
        done.resolve("stopped");
      };
      input.signal.addEventListener("abort", onAbort, { once: true });

      const openTimeout = setTimeout(() => {
        if (socket.readyState !== WebSocket.OPEN) {
          socket.close();
          done.reject(new DirectError({ reason: "offline" }));
        }
      }, 10_000);
      openTimeout.unref?.();

      socket.addEventListener("open", () => {
        clearTimeout(openTimeout);
        if (input.signal.aborted) {
          onAbort();
          return;
        }
        socket.send(
          JSON.stringify({
            type: "generate_response",
            data: {
              threadId,
              ...(model ? { model } : {}),
              ...(effort ? { reasoningEffort: effort } : {}),
              ...(mode === "readOnly" ? { readOnly: true } : {}),
              userMessage: { role: "user", parts: buildUserParts(input.message) },
            },
          }),
        );
      });

      socket.addEventListener("message", (event) => {
        try {
          const text = typeof event.data === "string" ? event.data : String(event.data);
          const outcome = mapper.handle(JSON.parse(text));
          if (outcome !== "continue") done.resolve(outcome);
        } catch {
          // Ignore malformed broadcast frames.
        }
      });

      socket.addEventListener("error", () => {
        clearTimeout(openTimeout);
        if (!mapper.ended) done.reject(new DirectError({ reason: "offline" }));
      });
      socket.addEventListener("close", () => {
        clearTimeout(openTimeout);
        if (!mapper.ended) done.resolve(stopSent ? "stopped" : "failed");
      });

      try {
        const outcome = await done.promise;
        if (outcome === "completed") {
          if (!mapper.streamedAssistant) {
            const history = await fetchJson(
              `${peer.origin}/api/threads/${encodeURIComponent(threadId)}/messages`,
            ).catch(() => []);
            const lastAssistant = [...rows(history)].toReversed().find((item) => {
              return string(fields(item.message ?? item).role) === "assistant";
            });
            if (lastAssistant) {
              const { text } = extractPartsText(
                fields(lastAssistant.message ?? lastAssistant).parts,
              );
              if (text) input.emit({ kind: "assistant", id: "result", text, partial: false });
            }
          }
          input.emit({ kind: "end", status: "completed" });
        } else if (outcome === "stopped") {
          input.emit({ kind: "end", status: "interrupted" });
        } else if (!mapper.ended) {
          input.emit({ kind: "end", status: "failed" });
        }
      } finally {
        clearTimeout(openTimeout);
        input.signal.removeEventListener("abort", onAbort);
        if (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING) {
          socket.close();
        }
        if (activeSocket === socket) {
          activeSocket = undefined;
          activeThreadId = undefined;
        }
      }
    },
    async steer(message, signal) {
      if (activeSocket && activeSocket.readyState === WebSocket.OPEN && activeThreadId) {
        activeSocket.send(
          JSON.stringify({
            type: "steer_generation",
            data: {
              threadId: activeThreadId,
              userMessage: { role: "user", parts: buildUserParts(message) },
            },
          }),
        );
        return;
      }
      if (!activeThreadId) return;
      const peer = await host.connect(signal);
      await fetchJson(
        `${peer.origin}/api/threads/${encodeURIComponent(activeThreadId)}/send`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text: message.text }),
        },
        signal,
      );
    },
    async interrupt() {
      if (activeSocket && activeSocket.readyState === WebSocket.OPEN && activeThreadId) {
        activeSocket.send(
          JSON.stringify({ type: "stop_generation", data: { threadId: activeThreadId } }),
        );
      }
    },
    dispose() {
      if (activeSocket && activeSocket.readyState === WebSocket.OPEN) {
        activeSocket.close();
      }
      activeSocket = undefined;
      activeThreadId = undefined;
      if (!sharedHost) host.dispose();
    },
  };
}
