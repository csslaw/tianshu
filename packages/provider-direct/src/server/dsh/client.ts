// @effect-diagnostics nodeBuiltinImport:off -- Rejoin only the original DSH session after a local transport interruption.
import * as NodeCrypto from "node:crypto";
import * as NodeTimersPromises from "node:timers/promises";
import * as DateTime from "effect/DateTime";
import type {
  DirectClient,
  DirectEntry,
  DirectEvent,
  DirectMessage,
  NativeTurn,
} from "../client.ts";
import {
  fields,
  rows,
  string,
  previousSessionIds,
  DirectError,
  isDirectError,
  type Fields,
} from "../value.ts";
import { type DshOptions } from "./host.ts";
import type { Connection, Follow, RemoteEventStream } from "./link.ts";
import { catalog, dshSkills, lookup, oldFile } from "./profile.ts";
import { DshTurn, address, history, records } from "./timeline.ts";

function notes(source: string) {
  return source
    .replace(/<user_request>\n?([\s\S]*?)\n?<\/user_request>/u, "$1")
    .replace(
      /\s*<(tianshu_instructions|t3_code_instructions|runtime_info|pull_request_linking)>[\s\S]*?<\/\1>\s*/gu,
      "\n\n",
    )
    .trim();
}

async function content(link: Connection, id: string, message: DirectMessage, signal: AbortSignal) {
  let text = notes(message.text);
  if (/\p{Sc}\w/u.test(text)) {
    const result = await link.call("skills/list", { request: { sessionId: id } }, signal);
    const names = new Set(rows(result.skills).map((s) => s.name));
    text = text.replace(
      /(^|\s)\p{Sc}([a-z0-9][a-z0-9_-]*)(?=\s|$)/gu,
      (raw: string, space: string, key: string) => (names.has(key) ? space + "/" + key : raw),
    );
  }
  const parts: Fields[] = text ? [{ type: "text", text }] : [];
  for (const file of message.files) {
    const data = Buffer.from(file.bytes).toString("base64");
    if (/^image\/(?:png|jpeg|webp|gif)$/u.test(file.mime)) {
      parts.push({ type: "image", mediaType: file.mime, data, name: file.name });
    } else {
      const uploaded = await link.call(
        "fileUploads/upload",
        { agentId: id, request: { data, name: file.name } },
        signal,
      );
      const receiptId = string(uploaded.receiptId);
      if (!receiptId || fields(uploaded.file).bytes !== file.bytes.byteLength)
        throw new DirectError({ reason: "attachment" });
      parts.push({ type: "file", receiptId });
    }
  }
  if (!parts.length) throw new DirectError({ reason: "request" });
  return parts;
}

async function sessions(link: Connection, cwd: string, signal: AbortSignal) {
  const sessions: DirectEntry[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  do {
    const page = await link.call("session/list", { _request: cursor ? { cursor } : {} }, signal);
    for (const item of rows(page.items)) {
      if (!item.sessionId || item.cwd !== cwd || item.blank) continue;
      const values = fields(fields(item.projections).values);
      const sessionId = String(item.sessionId);
      const title =
        string(values.title) ?? string(fields(values.sessionListMetadata).title) ?? sessionId;
      const model = fields(values.modelSelection);
      const at =
        typeof item.updatedAt === "number" && Math.abs(item.updatedAt) < 8e15
          ? DateTime.formatIso(DateTime.makeUnsafe(item.updatedAt))
          : undefined;
      sessions.push({
        sessionId,
        title,
        cwd,
        ...(at ? { updatedAt: at } : {}),
        ...(model.provider && model.model
          ? { model: String(model.provider) + "/" + String(model.model) }
          : {}),
      });
    }
    cursor = string(page.cursor);
    if (cursor && seen.has(cursor)) throw new DirectError({ reason: "incompatible" });
    if (cursor) seen.add(cursor);
  } while (cursor);
  return sessions;
}

async function prepare(link: Connection, options: DshOptions, input: NativeTurn) {
  const { message, cwd, sessionId: ref, signal } = input;
  const option = (keys: string[]) =>
    string(message.selection.options?.find((o) => keys.includes(o.id))?.value);
  const { models, modes } = await catalog(link, options, signal);
  const previous = ref ? await lookup(options, ref) : undefined;
  const selected = message.selection.model;
  const model = selected && selected !== "default" ? selected : string(previous?.previous.model);
  const route = model ? models.find((m) => m.id === model) : undefined;
  if (model && !route) throw new DirectError({ reason: "model" });
  const effort =
    option(["effort", "reasoningEffort", "thought_level", "reasoning_effort"]) ??
    (previous?.previous.model === model ? string(previous?.previous.effort) : undefined);
  if (route && effort && !route.efforts?.includes(effort))
    throw new DirectError({ reason: "model" });
  const mode = option(["mode", "preset", "agentPreset"]);
  let sessionId = previous?.sessionId;
  if (!sessionId) {
    const agentPreset = mode ?? modes.find((m) => m.isDefault)?.id;
    if (mode && !modes.some((m) => m.id === mode)) throw new DirectError({ reason: "request" });
    const ws = await link.call("workspace/create", { request: { path: cwd } }, signal);
    const workspaceId = string(fields(ws.workspace).workspaceId);
    const created = await link.call(
      "session/create",
      {
        request: {
          ...(workspaceId ? { workspaceId } : { cwd }),
          ...(agentPreset ? { agentPreset } : {}),
        },
      },
      signal,
    );
    sessionId = string(created.sessionId);
  }
  if (!sessionId) throw new DirectError({ reason: "missing" });
  input.emit({ kind: "bound", id: sessionId });
  if (route)
    await link.call(
      "session/selectModel",
      {
        request: {
          sessionId,
          model: route.model,
          provider: route.provider,
          ...(effort ? { reasoningEffort: effort } : {}),
        },
      },
      signal,
    );
  return { sessionId, mode, contextWindow: route?.contextWindow };
}

async function follow(link: Connection, turn: DshTurn, signal: AbortSignal, initial: boolean) {
  const buffered: Fields[] = [];
  let live = false;
  const feed = await link.follow(
    {
      address: address(turn.session),
      activate: true,
      assistantStream: true,
      maxMessages: initial ? 1 : 400,
    },
    signal,
    (item) => {
      if (live) turn.frame(item);
      else buffered.push(item);
    },
  );
  try {
    const opening = await feed.opening;
    if (typeof opening.cursor !== "number") throw new DirectError({ reason: "incompatible" });
    if (initial) turn.cursor = opening.cursor;
    else {
      const all = await records(link, turn.session, opening, signal, turn.cursor);
      for (const event of all) turn.apply(event);
    }
    for (const item of buffered) turn.frame(item);
    live = true;
    const values = fields(fields(opening.projections).values);
    const permissions = fields(values.permissions);
    const turnBoundary = fields(values.turnBoundary);
    const goalActive = string(fields(fields(fields(values.goal).current).goal).phase) === "active";
    const contextPressure = fields(values.contextPressure);
    return {
      feed,
      preset: string(values.agentPreset),
      permissionPreset: string(permissions.currentValue) ?? string(values.permissions),
      openTurn: turnBoundary.openTurnStartSeq != null,
      lastTurn: typeof turnBoundary.lastTurn === "number" ? turnBoundary.lastTurn : undefined,
      goalActive,
      contextUsed:
        typeof contextPressure.surfaceTokens === "number" && contextPressure.surfaceTokens > 0
          ? contextPressure.surfaceTokens
          : undefined,
      contextWindow:
        typeof contextPressure.contextWindow === "number" && contextPressure.contextWindow > 0
          ? contextPressure.contextWindow
          : undefined,
    };
  } catch (error) {
    feed.close();
    throw error;
  }
}

async function reconnect(link: Connection, turn: DshTurn, signal: AbortSignal) {
  for (let attempt = 1; attempt <= 6; attempt++) {
    try {
      const result = await follow(link, turn, signal, false);
      return result.feed;
    } catch (error) {
      if (signal.aborted || !isDirectError(error) || error.reason !== "offline") throw error;
      if (attempt !== 6) await NodeTimersPromises.setTimeout(400 * attempt, undefined, { signal });
    }
  }
  throw new DirectError({ reason: "unconfirmed" });
}

export function dshClient(options: DshOptions, link: Connection): DirectClient {
  let current: DshTurn | undefined;
  let busy = false;
  let lastSession:
    | { id: string; cursor: number; goalActive: boolean; contextWindow?: number }
    | undefined;
  const pendingApprovals = new Map<string, { eventId: string; stream: RemoteEventStream }>();
  return {
    canonicalSessionId: async (id) => (await lookup(options, id)).sessionId,
    async catalog(signal) {
      const [result, skills] = await Promise.all([
        catalog(link, options, signal),
        dshSkills(options),
      ]);
      return { ...result, skills };
    },
    async list(cwd, signal) {
      const [entries, saved] = await Promise.all([
        sessions(link, cwd, signal),
        oldFile(options, "sessions"),
      ]);
      const aliases = previousSessionIds(saved, "dsh");
      return entries.map((e) => ({ ...e, previousIds: aliases.get(e.sessionId) ?? [] }));
    },
    async history(ref, _cwd, signal) {
      const { sessionId } = await lookup(options, ref);
      return history(link, sessionId, signal);
    },
    async run(input) {
      if (busy) throw new DirectError({ reason: "busy" });
      if (input.resume) throw new DirectError({ reason: "unsupported" });
      busy = true;
      const { signal, message, emit } = input;
      let feed: Follow | undefined;
      let eventStream: RemoteEventStream | undefined;
      let sessionId: string | undefined;
      let turn: DshTurn | undefined;
      try {
        const prepared = await prepare(link, options, input);
        sessionId = prepared.sessionId;
        turn = new DshTurn(
          sessionId,
          emit,
          prepared.contextWindow ? { contextWindow: prepared.contextWindow } : undefined,
        );
        current = turn;
        const opening = await follow(link, turn, signal, true);
        feed = opening.feed;
        turn.goalActive = opening.goalActive;
        turn.contextWindow = opening.contextWindow ?? prepared.contextWindow;
        if (opening.contextUsed !== undefined) {
          emit({
            kind: "context",
            used: opening.contextUsed,
            ...(turn.contextWindow ? { window: turn.contextWindow } : {}),
          });
        }
        const desiredPreset =
          input.runtimeMode === "full-access"
            ? "danger-full-access"
            : input.runtimeMode === "approval-required"
              ? "workspace-write"
              : undefined;
        if (desiredPreset && opening.permissionPreset !== desiredPreset) {
          await link
            .call(
              "permissionPresets/set",
              { request: { sessionId, preset: desiredPreset } },
              signal,
            )
            .catch((error: unknown) => {
              if (!isDirectError(error) || error.reason !== "request") throw error;
            });
        }
        if (link.events && !turn.finished) {
          const activeSessionId = sessionId;
          const activeTurn = turn;
          eventStream = await link
            .events(signal, (frame, streamHandle) => {
              if (frame.type === "cancel") {
                const eventId = string(frame.eventId);
                const approvalId = eventId ? "approval:" + eventId : undefined;
                if (approvalId && pendingApprovals.delete(approvalId)) {
                  emit({ kind: "settled", id: approvalId });
                }
                return;
              }
              if (frame.type !== "waterfall") return;
              const eventId = string(frame.eventId);
              if (!eventId) return;
              if (
                frame.event === "approval/request" &&
                string(frame.agentId) === activeSessionId &&
                !activeTurn.finished
              ) {
                const req = fields(frame.request);
                const approvalId = "approval:" + eventId;
                const title = string(req.toolName) ?? "Tool";
                const description =
                  [string(req.reason), string(req.subject), string(req.command)]
                    .filter(Boolean)
                    .join("\n") || title;
                pendingApprovals.set(approvalId, { eventId, stream: streamHandle });
                emit({
                  kind: "approval",
                  id: approvalId,
                  title,
                  description,
                  options: [
                    { id: "allow", action: "accept", label: "Allow once" },
                    { id: "deny", action: "decline", label: "Decline" },
                  ],
                });
                return;
              }
              void streamHandle.answer(eventId, { kind: "next" }, signal).catch(() => undefined);
            })
            .catch(() => undefined);
        }
        if (prepared.mode && opening.preset && prepared.mode !== opening.preset)
          emit({
            kind: "notice",
            text: "DSH retained the session’s original agent preset (" + opening.preset + ").",
          });
        const steerIntoActive = opening.openTurn && opening.lastTurn !== undefined;
        if (steerIntoActive) {
          turn.running = opening.lastTurn;
        }
        const request = {
          sessionId,
          requestId: turn.id,
          mode: steerIntoActive ? "steer" : "queue",
          content: await content(link, sessionId, message, signal),
          clientTimeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        };
        if (turn.finished) return;
        const send = async () => {
          const response = await link.call("session/prompt", { request }, signal);
          if (!response.accepted) throw new DirectError({ reason: "unconfirmed" });
        };
        let uncertain = false;
        try {
          await send();
        } catch (error) {
          if (!isDirectError(error) || error.reason !== "unconfirmed") throw error;
          uncertain = true;
        }
        for (let attempt = 0; !turn.finished; attempt++) {
          if (!uncertain) await Promise.race([turn.ended.promise, feed.ended]);
          if (turn.finished) break;
          if (signal.aborted) return turn.finish("interrupted");
          if (attempt >= 5) throw new DirectError({ reason: "unconfirmed" });
          feed.close();
          feed = await reconnect(link, turn, signal);
          if (uncertain && !turn.admitted && !turn.finished) await send();
          uncertain = false;
        }
      } finally {
        for (const approval of pendingApprovals.values()) {
          void approval.stream
            .answer(
              approval.eventId,
              { kind: "result", value: "cancelled" },
              AbortSignal.timeout(2000),
            )
            .catch(() => undefined);
        }
        pendingApprovals.clear();
        eventStream?.close();
        feed?.close();
        if (sessionId && turn) {
          lastSession = {
            id: sessionId,
            cursor: turn.cursor,
            goalActive: turn.goalActive,
            ...(turn.contextWindow ? { contextWindow: turn.contextWindow } : {}),
          };
        }
        current = undefined;
        busy = false;
      }
    },
    async next(signal) {
      if (!lastSession || !lastSession.goalActive || busy) return [];
      const session = lastSession;
      const events: DirectEvent[] = [];
      const turn = new DshTurn(session.id, (event) => events.push(event), {
        autonomous: true,
        goalActive: true,
        ...(session.contextWindow ? { contextWindow: session.contextWindow } : {}),
      });
      turn.cursor = session.cursor;
      let feed: Follow | undefined;
      try {
        const opening = await follow(link, turn, signal, false);
        feed = opening.feed;
        turn.goalActive = opening.goalActive;
        turn.contextWindow = opening.contextWindow ?? session.contextWindow;
        for (let attempt = 0; !turn.finished; attempt++) {
          await Promise.race([turn.ended.promise, feed.ended]);
          if (turn.finished) break;
          if (signal.aborted) return [];
          if (attempt >= 5) return [];
          feed.close();
          feed = await reconnect(link, turn, signal);
        }
        return turn.finished ? events : [];
      } catch {
        return [];
      } finally {
        feed?.close();
        lastSession = {
          id: session.id,
          cursor: Math.max(session.cursor, turn.cursor),
          goalActive: turn.goalActive,
          ...(turn.contextWindow ? { contextWindow: turn.contextWindow } : {}),
        };
      }
    },
    async steer(message, signal) {
      const turn = current;
      if (!turn || turn.finished || turn.active === undefined)
        throw new DirectError({ reason: "busy" });
      const parts = await content(link, turn.session, message, signal);
      if (turn.finished) throw new DirectError({ reason: "busy" });
      await link.call(
        "session/prompt",
        {
          request: {
            sessionId: turn.session,
            requestId: NodeCrypto.randomUUID(),
            mode: "steer",
            content: parts,
          },
        },
        signal,
      );
    },
    async interrupt(signal) {
      const turn = current;
      if (!turn || turn.finished) return;
      const sessionId = turn.session;
      if (turn.active === undefined) {
        if (!turn.queued) throw new DirectError({ reason: "unconfirmed" });
        try {
          await link.call(
            "session/updateQueue",
            { request: { sessionId, itemId: turn.queued, action: { kind: "remove" } } },
            signal,
          );
          turn.finish("interrupted");
          return;
        } catch (error) {
          if (!isDirectError(error) || error.reason !== "missing" || turn.active === undefined)
            throw error;
        }
      } else if (turn.joined && turn.queued) {
        await link
          .call(
            "session/updateQueue",
            { request: { sessionId, itemId: turn.queued, action: { kind: "remove" } } },
            signal,
          )
          .catch((error: unknown) => {
            if (!isDirectError(error) || error.reason !== "missing") throw error;
          });
      }
      if (turn.finished) return;
      await link.call("session/cancel", { request: { sessionId } }, signal);
      turn.stopped = true;
    },
    async answer(id, decision, values, signal) {
      const approval = pendingApprovals.get(id);
      if (approval) {
        pendingApprovals.delete(id);
        const outcome =
          decision === "accept" || decision === "acceptForSession" || decision === "acceptAlways"
            ? "allowed-once"
            : decision === "cancel"
              ? "cancelled"
              : "rejected";
        await approval.stream.answer(approval.eventId, { kind: "result", value: outcome }, signal);
        return;
      }
      const turn = current;
      const questions = turn?.questions.get(id);
      if (!turn || !questions || !values) throw new DirectError({ reason: "missing" });
      const answers = questions.map((q) => {
        const value = values[q.id];
        const list = (Array.isArray(value) ? value : [value]).filter(
          (v): v is string => typeof v === "string",
        );
        const selected = list.filter((v) => q.options.some((o) => o.label === v));
        const custom = list.filter((v) => !selected.includes(v)).join(", ");
        return { id: q.id, selected, ...(custom ? { custom } : {}) };
      });
      const result = await link.call(
        "userQuestions/answer",
        { agentId: turn.session, callId: id, answer: { answers } },
        signal,
      );
      if (result.accepted === false) throw new DirectError({ reason: "missing" });
      turn.questions.delete(id);
    },
    dispose() {
      link.dispose();
    },
  };
}
