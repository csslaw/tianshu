import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { ProviderInstanceId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import type { DirectEvent, NativeTurn } from "../client.ts";
import { fields, type Fields } from "../value.ts";
import { zcodeClient } from "./client.ts";
import type { appServer } from "./stdio.ts";

const plan = "account:bigmodel-individual-coding-plan";
const model = "builtin:bigmodel-coding-plan\\small";
const signal = new AbortController().signal;
const sessionId = "session_existing";

const setup = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = yield* fs.makeTempDirectoryScoped();
  const base = path.join(home, ".zcode", "v2");
  yield* fs.makeDirectory(base, { recursive: true });
  const table = path.join(base, "table.json");
  yield* fs.writeFileString(
    path.join(base, "4.0.0.json"),
    JSON.stringify({
      revision: 8,
      config: {
        providerConfigRules: {
          providerRules: [{ providerId: plan, config: { builtinModelIds: ["small", "newer"] } }],
        },
      },
    }),
  );
  yield* fs.writeFileString(
    table,
    JSON.stringify({
      revision: 7,
      config: {
        providerConfigRules: {
          providerRules: [
            { providerId: plan, config: { builtinModelIds: ["small"] } },
            {
              providerId: "account:zai-individual-coding-plan",
              config: { builtinModelIds: ["other"] },
            },
          ],
        },
      },
    }),
  );
  yield* fs.writeFileString(
    path.join(base, "config.json"),
    JSON.stringify({
      provider: {
        "builtin:bigmodel-coding-plan": { enabled: true, options: { apiKey: "synthetic-plan" } },
        "builtin:zai-coding-plan": { enabled: false, options: { apiKey: "disabled-plan" } },
      },
    }),
  );
  yield* fs.writeFileString(
    path.join(base, "acp-lazy-sessions.json"),
    JSON.stringify({ legacy: { zcodeSid: sessionId } }),
  );
  return {
    home,
    tablesDir: base,
    env: { ZCODE_APP_VERSION: "4.0.0", ZCODE_BUILTIN_PROVIDER_CONFIG_FILE: table },
    platform: "darwin" as const,
    arch: "arm64" as const,
    config: { binaryPath: "fixture" },
  };
});

function fixture() {
  const sent: { method: string; params: Fields }[] = [];
  const events: DirectEvent[] = [];
  const replies = new Map<string | number, Fields>();
  const approval = Promise.withResolvers<void>();
  const start: typeof appServer = (_cmd, _env, cwd, receive, interact) => ({
    call: async (method, params): Promise<Fields> => {
      sent.push({ method, params });
      switch (method) {
        case "provider/updateAccountConfig": {
          for (const id of [plan, "account:zai-individual-coding-plan", "untrusted"])
            interact({
              id,
              method: "interaction/requestProviderRuntimeHeaders",
              params: { modelSelection: { providerId: id } },
            });
          return {};
        }
        case "session/list":
          return {
            sessions: [
              { sessionId, workspace: { workspacePath: cwd } },
              { sessionId: "not-here", workspace: { workspacePath: cwd + "-other" } },
              { sessionId: "delegate", sessionKind: "subagent" },
            ],
          };
        case "session/resume":
          return {
            session: { sessionId },
            settings: {
              model: {
                available: [
                  {
                    ref: { providerId: plan, modelId: "small" },
                    reasoning: { levels: [{ value: "low" }] },
                  },
                ],
              },
            },
          };
        case "session/send": {
          const event = (type: string, payload: Fields = {}, turnId = "active") =>
            receive({ method: "session/event", params: { sessionId, turnId, type, payload } });
          event("turn.started");
          event("model.streaming", { kind: "text_delta", delta: "he" });
          event("turn.completed", {}, "older");
          interact({
            id: 5,
            method: "interaction/requestPermission",
            params: { sessionId, toolName: "Write" },
          });
          approval.resolve();
          return {};
        }
        default:
          return {};
      }
    },
    answer: (id, result) => {
      replies.set(id, result);
      if (id === 5) {
        receive({
          method: "session/event",
          params: {
            sessionId,
            turnId: "active",
            type: "model.streaming",
            payload: { kind: "text_delta", delta: "llo" },
          },
        });
        receive({
          method: "session/event",
          params: {
            sessionId,
            turnId: "active",
            type: "turn.completed",
            payload: { resultType: "success" },
          },
        });
      }
    },
    connected: () => true,
    dispose: () => {},
  });
  const turn: NativeTurn = {
    cwd: "/studio",
    sessionId: "legacy",
    signal,
    emit: (e) => events.push(e),
    tools: { url: "http://127.0.0.1:1234/mcp", authorization: "Bearer synthetic" },
    message: {
      id: "msg",
      text: "hello",
      selection: { instanceId: ProviderInstanceId.make("zcode"), model },
      files: [
        {
          name: "note.txt",
          mime: "text/plain",
          path: "/studio/note.txt",
          bytes: Uint8Array.of(65),
        },
        { name: "photo.png", mime: "image/png", bytes: Uint8Array.of(65) },
      ],
    },
  };
  return { turn, start, sent, events, replies, approval };
}

it.layer(NodeServices.layer)("ZCode native sessions", (it) => {
  it.effect(
    "maps old conversation ids, scopes plan credentials and keeps the user's decision on the active turn",
    () =>
      Effect.gen(function* () {
        const options = yield* setup;
        const { turn, start, sent, events, replies, approval } = fixture();
        const client = zcodeClient(options, start);
        yield* Effect.promise(async () => {
          expect((await client.catalog(signal)).models.map((m) => m.id)).toEqual([
            model,
            "builtin:bigmodel-coding-plan\\newer",
          ]);
          expect(await client.list(turn.cwd, signal)).toMatchObject([
            { sessionId, previousIds: ["legacy"] },
          ]);
          expect([...replies.entries()]).toEqual([
            [plan, { headersApplied: true, requestAuth: { apiKey: "synthetic-plan" } }],
          ]);
          const run = client.run(turn);
          await approval.promise;
          expect(events.at(-1)).toMatchObject({ kind: "approval", id: "5" });
          await client.answer?.("5", "decline", undefined, signal);
          await run;
          expect(replies.get(5)).toEqual({ decision: "deny" });
          expect(events).toContainEqual({ kind: "bound", id: sessionId });
          expect(events.at(-2)).toMatchObject({ kind: "assistant", text: "hello" });
          expect(events.filter((e) => e.kind === "end")).toEqual([
            { kind: "end", status: "completed" },
          ]);
          expect(sent.map((x) => x.method)).toEqual([
            "provider/updateAccountConfig",
            "session/list",
            "session/resume",
            "session/subscribe",
            "session/setModel",
            "session/send",
          ]);
          expect(sent[0]?.params).toMatchObject({
            providers: { [plan]: { builtinModelIds: ["small", "newer"] } },
          });
          expect(sent[2]?.params).toMatchObject({
            sessionId,
            mcpServers: [
              { name: "t3", headers: [{ name: "Authorization", value: "Bearer synthetic" }] },
            ],
          });
          expect(fields(sent[4]?.params.model)).toEqual({
            providerId: plan,
            modelId: "small",
            options: { reasoningLevel: "low" },
          });
          expect(sent[5]?.params.attachments).toMatchObject([
            { kind: "file", localPath: "/studio/note.txt" },
            { kind: "image", dataBase64: "QQ==" },
          ]);
          expect(JSON.stringify(sent)).not.toContain("synthetic-plan");
          client.dispose?.();
        });
      }),
  );
  it.effect("does not run a different model when a selected model has disappeared", () =>
    Effect.gen(function* () {
      const { start, turn, sent } = fixture();
      const client = zcodeClient(yield* setup, start);
      yield* Effect.promise(async () => {
        await expect(
          client.run({
            ...turn,
            message: {
              ...turn.message,
              selection: { ...turn.message.selection, model: "custom\\gone" },
            },
          }),
        ).rejects.toMatchObject({ reason: "model" });
        expect(sent.some((s) => s.method === "session/send")).toBe(false);
        client.dispose?.();
      });
    }),
  );
  it.effect(
    "applies runtimeMode, forwards turn.failed reason, and settles resolved permissions",
    () =>
      Effect.gen(function* () {
        const sent: { method: string; params: Fields }[] = [];
        const events: DirectEvent[] = [];
        const asked = Promise.withResolvers<void>();
        let emitEvent = (_packet: { method: string; params: Fields }) => {};
        const start: typeof appServer = (_cmd, _env, _cwd, receive, interact) => {
          emitEvent = receive;
          return {
            call: async (method, params): Promise<Fields> => {
              sent.push({ method, params });
              if (method === "session/create") {
                return {
                  session: { sessionId: "s-yolo" },
                  settings: { mode: { current: "guarded" } },
                };
              }
              if (method === "session/send") {
                receive({
                  method: "session/event",
                  params: { sessionId: "s-yolo", turnId: "t1", type: "turn.started", payload: {} },
                });
                interact({
                  id: 9,
                  method: "interaction/requestPermission",
                  params: { sessionId: "s-yolo", toolCallId: "tc-9", toolName: "Bash" },
                });
                asked.resolve();
              }
              return {};
            },
            answer: () => {},
            connected: () => true,
            dispose: () => {},
          };
        };
        const options = yield* setup;
        const client = zcodeClient(options, start);
        yield* Effect.promise(async () => {
          const run = client.run({
            cwd: "/studio",
            runtimeMode: "full-access",
            signal,
            emit: (e) => events.push(e),
            message: {
              id: "m1",
              text: "go",
              files: [],
              selection: { instanceId: ProviderInstanceId.make("zcode"), model: "default" },
            },
          });
          await asked.promise;
          expect(sent.find((s) => s.method === "session/create")?.params).toMatchObject({
            mode: "yolo",
          });
          expect(sent.find((s) => s.method === "session/setMode")?.params).toEqual({
            sessionId: "s-yolo",
            mode: "yolo",
          });
          emitEvent({
            method: "session/event",
            params: {
              sessionId: "s-yolo",
              turnId: "t1",
              type: "permission.resolved",
              payload: { toolCallId: "tc-9" },
            },
          });
          emitEvent({
            method: "session/event",
            params: {
              sessionId: "s-yolo",
              turnId: "t1",
              type: "turn.failed",
              payload: { error: { message: "Rate limit", underlyingErrorMessage: "HTTP 429" } },
            },
          });
          await run;
          expect(events).toContainEqual({ kind: "settled", id: "9" });
          expect(events.at(-1)).toEqual({ kind: "end", status: "failed", reason: "HTTP 429" });
          client.dispose?.();
        });
      }),
  );
});
