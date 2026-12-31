import * as DateTime from "effect/DateTime";
import type { DirectClient, DirectMessage, DirectEvent, NativeTurn } from "../client.ts";
import { DirectError, fields, rows, string, previousSessionIds, type Fields } from "../value.ts";
import { appServer, type AppServer, type Request } from "./stdio.ts";
import {
  resolveZcode,
  sessionId,
  sessionMap,
  type AppOptions,
  preferences,
} from "./environment.ts";
import { interaction, response, ZcodeTurn, zcodeHistory } from "./events.ts";
import { zcodeConfigProviderId } from "./models.ts";

function selected(message: DirectMessage, available: Fields[]) {
  const choice = message.selection.model;
  if (!choice || choice === "default") return;
  const split = choice.indexOf("\\");
  if (split < 0) throw new DirectError({ reason: "model" });
  const requested = choice.slice(0, split);
  const modelId = choice.slice(split + 1);
  const possible = available
    .map((a) => ({ ...a, ...fields(a.ref) }))
    .filter((a) => a.modelId === modelId);
  const item =
    possible.find((a) => a.providerId === requested) ??
    possible.find((a) => zcodeConfigProviderId(String(a.providerId)) === requested);
  if (available.length && !item) throw new DirectError({ reason: "model" });
  const providerId = string(item?.providerId) ?? requested;
  const reasoning = fields(item?.reasoning);
  const effort =
    string(
      message.selection.options?.find((o) =>
        ["effort", "reasoningEffort", "reasoningLevel", "thought_level"].includes(o.id),
      )?.value,
    ) ??
    string(reasoning.defaultLevel) ??
    string(rows(reasoning.levels)[0]?.value);
  if (
    effort &&
    rows(reasoning.levels).length &&
    !rows(reasoning.levels).some((level) => level.value === effort)
  )
    throw new DirectError({ reason: "model" });
  return { providerId, modelId, ...(effort ? { options: { reasoningLevel: effort } } : {}) };
}
function content(id: string, message: DirectMessage) {
  const attachments = message.files.map((f) => {
    const kind =
      f.mime === "application/pdf" ? "pdf" : f.mime.startsWith("image/") ? "image" : "file";
    if (kind === "file" && !f.path) throw new DirectError({ reason: "attachment" });
    return {
      kind,
      filename: f.name,
      mimeType: f.mime,
      sizeBytes: f.bytes.byteLength,
      ...(kind === "file"
        ? { localPath: f.path }
        : { dataBase64: Buffer.from(f.bytes).toString("base64") }),
    };
  });
  return { sessionId: id, content: message.text, ...(attachments.length ? { attachments } : {}) };
}
const workspace = (cwd: string) => ({ workspaceKey: cwd, workspacePath: cwd });

export function zcodeClient(options: AppOptions, start = appServer): DirectClient {
  let connection: AppServer | undefined;
  let currentId: string | undefined;
  let current: ZcodeTurn | undefined;
  let emit: ((event: DirectEvent) => void) | undefined;
  let opening: Promise<AppServer> | undefined;
  let closed = false;
  const questions = new Map<string, Request>();
  const launch = async (cwd: string) => {
    const profile = await resolveZcode(options);
    if (closed) throw new DirectError({ reason: "interrupted" });
    const settings = profile.settings;
    const engine = start(
      profile.engine,
      profile.env,
      cwd,
      ({ method, params }) => {
        if (!current || params.sessionId !== currentId) return;
        if (method === "session/event") current.receive(params);
        if (method === "state.updated") current.receive({ type: method, payload: params });
      },
      (req) => {
        if (req.method === "interaction/requestProviderRuntimeHeaders") {
          const auth = profile.auth(req.params);
          if (!auth) return false;
          engine.answer(req.id, auth);
          return true;
        }
        if (req.method === "session/requestRuntimePreferences") {
          engine.answer(req.id, preferences(settings));
          return true;
        }
        if (req.method === "session/readReplyLanguage") {
          engine.answer(req.id, { language: string(settings.replyLanguage) ?? null });
          return true;
        }
        const id = string(req.params.sessionId);
        if ((id && id !== currentId) || !emit || !current) return false;
        if (!interaction(req, emit)) return false;
        questions.set(String(req.id), req);
        return true;
      },
      () => {
        if (connection !== engine) return;
        connection = undefined;
        currentId = undefined;
        current?.finish(current.stopping ? "interrupted" : "failed");
      },
      options.platform,
    );
    connection = engine;
    const snapshot = profile.snapshot;
    if (snapshot)
      try {
        await engine.call("provider/updateAccountConfig", snapshot, AbortSignal.timeout(30000));
      } catch (error) {
        engine.dispose();
        throw error;
      }
    return engine;
  };
  const connect = (cwd: string) => {
    if (opening) return opening;
    if (closed) throw new DirectError({ reason: "interrupted" });
    if (connection?.connected()) return Promise.resolve(connection);
    return (opening ??= launch(cwd).finally(() => {
      opening = undefined;
    }));
  };
  const use = async (engine: AppServer, input: NativeTurn) => {
    const { cwd, message, signal, sessionId: ref } = input;
    const id = ref ? await sessionId(options, ref) : undefined;
    const integration = input.tools
      ? {
          mcpServers: [
            {
              type: "http",
              name: "t3",
              url: input.tools.url,
              headers: [{ name: "Authorization", value: input.tools.authorization }],
            },
          ],
        }
      : {};
    const explicitMode = string(message.selection.options?.find((o) => o.id === "mode")?.value);
    const desiredMode =
      explicitMode && ["guarded", "plan", "yolo"].includes(explicitMode)
        ? explicitMode
        : input.runtimeMode === "full-access"
          ? "yolo"
          : input.runtimeMode === "approval-required"
            ? "guarded"
            : undefined;
    let data: Fields;
    if (id && currentId === id) {
      data = await engine.call("session/read", { sessionId: id }, signal);
    } else {
      if (id) {
        data = await engine.call("session/resume", { sessionId: id, ...integration }, signal);
      } else {
        data = await engine.call(
          "session/create",
          { workspace: workspace(cwd), mode: desiredMode ?? "guarded", ...integration },
          signal,
        );
      }
    }
    const actual = string(fields(data.session).sessionId) ?? string(data.sessionId);
    if (!actual || (id && actual !== id)) throw new DirectError({ reason: "missing" });
    if (currentId !== actual)
      await engine.call(
        "session/subscribe",
        { sessionId: actual, deliveryKind: "desktop-continuous", includeSnapshot: false },
        signal,
      );
    currentId = actual;
    input.emit({ kind: "bound", id: actual });
    const settings = fields(data.settings);
    const choice = selected(message, rows(fields(settings.model).available));
    if (choice)
      await engine.call(
        "session/setModel",
        { sessionId: actual, model: choice, persistAsWorkspaceLastUsed: false },
        signal,
      );
    if (desiredMode && desiredMode !== fields(settings.mode).current)
      await engine.call("session/setMode", { sessionId: actual, mode: desiredMode }, signal);
    return actual;
  };
  return {
    canonicalSessionId: (id) => sessionId(options, id),
    async catalog() {
      const { models, version } = await resolveZcode(options);
      return {
        models,
        ...(version ? { version } : {}),
        modes: [
          { id: "guarded", label: "Guarded", isDefault: true },
          { id: "plan", label: "Plan" },
        ],
      };
    },
    async list(cwd, signal) {
      const engine = await connect(cwd);
      const result = await engine.call("session/list", { workspace: workspace(cwd) }, signal);
      const aliases = previousSessionIds(await sessionMap(options), "zcodeSid");
      return rows(result.sessions).flatMap((s) => {
        const id = string(s.sessionId);
        const folder = string(fields(s.workspace).workspacePath);
        if (!id || (folder && folder !== cwd) || (s.sessionKind && s.sessionKind !== "interactive"))
          return [];
        const at =
          typeof s.updatedAt === "number" && Math.abs(s.updatedAt) < 8e15
            ? DateTime.formatIso(DateTime.makeUnsafe(s.updatedAt))
            : undefined;
        return [
          {
            sessionId: id,
            previousIds: aliases.get(id) ?? [],
            cwd,
            title: string(s.title) ?? id,
            ...(at ? { updatedAt: at } : {}),
          },
        ];
      });
    },
    async history(reference, cwd, signal) {
      const id = await sessionId(options, reference);
      const engine = await connect(cwd);
      const result = await engine.call("session/messages", { sessionId: id }, signal);
      return zcodeHistory(result);
    },
    async run(input) {
      if (current) throw new DirectError({ reason: "busy" });
      if (input.resume) throw new DirectError({ reason: "unsupported" });
      const turn = new ZcodeTurn(input.emit, (resolved) => {
        for (const [key, req] of questions) {
          const matchesRequest =
            resolved.requestId !== undefined &&
            (key === resolved.requestId || string(req.params.requestId) === resolved.requestId);
          const matchesTool =
            resolved.toolCallId !== undefined &&
            string(req.params.toolCallId) === resolved.toolCallId;
          if (matchesRequest || matchesTool) {
            questions.delete(key);
            input.emit({ kind: "settled", id: key });
          }
        }
      });
      current = turn;
      emit = input.emit;
      const cancel = () => turn.finish("interrupted");
      input.signal.addEventListener("abort", cancel, { once: true });
      try {
        input.signal.throwIfAborted();
        const engine = await connect(input.cwd);
        const id = await use(engine, input);
        if (turn.stopping) return cancel();
        await engine.call("session/send", content(id, input.message), input.signal);
        await turn.done.promise;
      } finally {
        input.signal.removeEventListener("abort", cancel);
        for (const req of questions.values())
          if (connection?.connected()) connection.answer(req.id, response(req, "cancel"));
        questions.clear();
        current = undefined;
        emit = undefined;
      }
    },
    async answer(id, decision, answers) {
      const request = questions.get(id);
      if (!request || !connection) throw new DirectError({ reason: "missing" });
      connection.answer(request.id, response(request, decision, answers));
      questions.delete(id);
    },
    async interrupt(signal) {
      const turn = current;
      if (!turn || turn.ended) return;
      turn.stopping = true;
      if (currentId && connection)
        await connection.call("session/stop", { sessionId: currentId }, signal);
    },
    async steer(message, signal) {
      if (!current || current.stopping || !currentId || !connection)
        throw new DirectError({ reason: "busy" });
      await connection.call("session/send", content(currentId, message), signal);
    },
    dispose() {
      closed = true;
      connection?.dispose();
    },
  };
}
