// @effect-diagnostics nodeBuiltinImport:off -- Creates temp WorkBuddy fixtures to test model/session/history readers.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "@effect/vitest";
import { ProviderDriverKind, ProviderInstanceId, ServerProviderSkill } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import type { DirectEvent } from "../client.ts";
import { buildWorkbuddyArgs, createWorkbuddyEventMapper } from "./client.ts";
import {
  listWorkbuddySessions,
  parseWorkbuddyModels,
  readWorkbuddyHistory,
  readWorkbuddySkills,
} from "./profile.ts";

const ServerProviderSkills = Schema.Array(ServerProviderSkill);
const decodeSkills = Schema.decodeUnknownSync(ServerProviderSkills);
const encodeSkills = Schema.encodeSync(ServerProviderSkills);

describe("workbuddy direct client", () => {
  it("merges custom-local models first and keeps official models deduplicated", () => {
    const models = parseWorkbuddyModels(
      {
        models: [
          { id: "default", name: "Default" },
          {
            id: "deepseek-v4-pro",
            name: "Deepseek-V4-Pro",
            maxInputTokens: 1000000,
            supportsReasoning: true,
          },
        ],
      },
      [
        {
          id: "auto/deepseek-v4.1-flash",
          name: "DeepSeek Flash",
          maxInputTokens: 512000,
          reasoning: { defaultEffort: "high", supportedEfforts: ["low", "high", "max"] },
        },
        {
          id: "custom-local:glm-5.4",
          name: "GLM 5.4",
        },
      ],
    );
    expect(models).toEqual([
      {
        id: "custom-local:auto/deepseek-v4.1-flash",
        label: "DeepSeek Flash",
        isDefault: true,
        contextWindow: 512000,
        efforts: ["low", "high", "max"],
        defaultEffort: "high",
      },
      { id: "custom-local:glm-5.4", label: "GLM 5.4" },
      { id: "auto", label: "Auto" },
      {
        id: "deepseek-v4-pro",
        label: "Deepseek-V4-Pro",
        contextWindow: 1000000,
        efforts: ["low", "medium", "high"],
        defaultEffort: "medium",
      },
    ]);
  });

  it("builds print stream-json args with model, effort, permission, resume, and schema", () => {
    const args = buildWorkbuddyArgs("/app/codebuddy-lite-wb.mjs", {
      cwd: "/workspace",
      sessionId: "sess-1",
      runtimeMode: "full-access",
      outputSchema: { type: "object" },
      emit: () => {},
      signal: new AbortController().signal,
      message: {
        id: "m1",
        text: "hello",
        files: [],
        selection: {
          instanceId: ProviderInstanceId.make("workbuddy"),
          model: "custom-local:auto/deepseek-v4.1-flash",
          options: [{ id: "effort", value: "high" }],
        },
      },
    });
    expect(args).toEqual([
      "/app/codebuddy-lite-wb.mjs",
      "--print",
      "--output-format",
      "stream-json",
      "--include-partial-messages",
      "--model",
      "custom-local:auto/deepseek-v4.1-flash",
      "--effort",
      "high",
      "--permission-mode",
      "bypassPermissions",
      "-y",
      "--resume",
      "sess-1",
      "--json-schema",
      '{"type":"object"}',
    ]);
    expect(ProviderDriverKind.make("workbuddy")).toBe("workbuddy");
  });

  it("maps init, stream deltas, tools, usage, and result without duplicate assistant text", () => {
    const events: DirectEvent[] = [];
    const mapper = createWorkbuddyEventMapper((event) => events.push(event));
    mapper.handle({ type: "system", subtype: "init", uuid: "u1", session_id: "s1" });
    mapper.handle({
      type: "stream_event",
      _messageId: "msg1",
      event: { type: "content_block_start", index: 0, content_block: { type: "thinking" } },
    });
    mapper.handle({
      type: "stream_event",
      _messageId: "msg1",
      event: {
        type: "content_block_delta",
        index: 0,
        delta: { type: "thinking_delta", thinking: "hmm" },
      },
    });
    mapper.handle({
      type: "stream_event",
      _messageId: "msg1",
      event: { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "O" } },
    });
    mapper.handle({
      type: "stream_event",
      _messageId: "msg1",
      event: { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "K" } },
    });
    mapper.handle({
      type: "stream_event",
      _messageId: "msg1",
      event: { type: "content_block_stop", index: 1 },
    });
    mapper.handle({
      type: "assistant",
      message: {
        id: "msg1",
        content: [
          { type: "text", text: "OK" },
          { type: "tool_use", id: "tool_1", name: "Bash", input: { command: "ls" } },
        ],
      },
    });
    mapper.handle({
      type: "user",
      message: {
        content: [
          { type: "tool_result", tool_use_id: "tool_1", content: "README.md", is_error: false },
        ],
      },
    });
    mapper.handle({
      type: "assistant",
      message: {
        id: "msg2",
        content: [{ type: "text", text: "Done step 2" }],
      },
    });
    mapper.handle({
      type: "system",
      subtype: "usage_update",
      _meta: { "codebuddy.ai/contextUsed": 12345 },
    });
    mapper.handle({
      type: "result",
      subtype: "success",
      is_error: false,
      result: "Done step 2",
    });
    expect(events).toEqual([
      { kind: "bound", id: "s1" },
      { kind: "started", id: "u1" },
      { kind: "reasoning", id: "msg1:0", text: "hmm", partial: true },
      { kind: "assistant", id: "msg1:1", text: "O", partial: true },
      { kind: "assistant", id: "msg1:1", text: "OK", partial: true },
      { kind: "assistant", id: "msg1:1", text: "OK", partial: false },
      { kind: "assistant", id: "msg1:0", text: "OK", partial: false },
      { kind: "tool", id: "tool_1", name: "Bash", input: { command: "ls" }, status: "running" },
      {
        kind: "tool",
        id: "tool_1",
        name: "Bash",
        input: { command: "ls" },
        output: "README.md",
        status: "completed",
      },
      { kind: "assistant", id: "msg2:0", text: "Done step 2", partial: false },
      { kind: "context", used: 12345 },
      { kind: "end", status: "completed" },
    ]);
  });

  it("maps error results and fallback non-streamed assistant messages", () => {
    const fallbackEvents: DirectEvent[] = [];
    const fallback = createWorkbuddyEventMapper((event) => fallbackEvents.push(event));
    fallback.handle({ type: "result", subtype: "success", is_error: false, result: "Done" });
    expect(fallbackEvents).toEqual([
      { kind: "assistant", id: "result", text: "Done", partial: false },
      { kind: "end", status: "completed" },
    ]);

    const errEvents: DirectEvent[] = [];
    const err = createWorkbuddyEventMapper((event) => errEvents.push(event));
    err.handle({
      type: "result",
      subtype: "error_during_execution",
      is_error: true,
      errors: ["Authentication required. Please use /login"],
    });
    expect(errEvents).toEqual([
      { kind: "end", status: "failed", reason: "Authentication required. Please use /login" },
    ]);
  });

  it("lists and reads WorkBuddy project JSONL sessions matching cwd", async () => {
    const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "wb-test-"));
    try {
      const dir = NodePath.join(root, "projects", "Users-demo-app");
      NodeFS.mkdirSync(dir, { recursive: true });
      NodeFS.writeFileSync(
        NodePath.join(dir, "wb-sess-1.jsonl"),
        [
          JSON.stringify({
            id: "1",
            type: "message",
            role: "user",
            sessionId: "wb-sess-1",
            cwd: "/demo/app",
            timestamp: "2026-12-30T01:00:00Z",
            content: [{ type: "input_text", text: "Check README" }],
          }),
          JSON.stringify({
            id: "2",
            type: "reasoning",
            sessionId: "wb-sess-1",
            cwd: "/demo/app",
            timestamp: "2026-12-30T01:00:01Z",
            content: [{ type: "text", text: "Inspecting file" }],
          }),
          JSON.stringify({
            id: "3",
            type: "message",
            role: "assistant",
            sessionId: "wb-sess-1",
            cwd: "/demo/app",
            timestamp: "2026-12-30T01:00:02Z",
            providerData: { model: "custom-local:auto/deepseek-v4.1-flash" },
            content: [{ type: "output_text", text: "Looks good" }],
          }),
        ].join("\n"),
      );
      const list = await listWorkbuddySessions(root, "/demo/app");
      expect(list).toHaveLength(1);
      expect(list[0]).toMatchObject({
        sessionId: "wb-sess-1",
        title: "Check README",
        cwd: "/demo/app",
        model: "custom-local:auto/deepseek-v4.1-flash",
      });
      expect(await listWorkbuddySessions(root, "/other/app")).toEqual([]);
      expect(await readWorkbuddyHistory(root, "wb-sess-1", "/demo/app")).toEqual([
        { id: "1", role: "user", text: "Check README", at: "2026-12-30T01:00:00Z" },
        { id: "2", role: "reasoning", text: "Inspecting file", at: "2026-12-30T01:00:01Z" },
        { id: "3", role: "assistant", text: "Looks good", at: "2026-12-30T01:00:02Z" },
      ]);

      const skillDir = NodePath.join(root, "skills", "brief");
      const skillFile = NodePath.join(skillDir, "SKILL.md");
      NodeFS.mkdirSync(skillDir, { recursive: true });
      NodeFS.writeFileSync(skillFile, '---\ndescription: "Draft brief"\n---\n');
      const skills = await readWorkbuddySkills(root);
      expect(skills).toEqual([
        { name: "brief", path: skillFile, enabled: true, description: "Draft brief" },
      ]);
      expect(decodeSkills(skills)).toEqual(skills);
      expect(encodeSkills(skills)).toEqual(skills);
    } finally {
      NodeFS.rmSync(root, { recursive: true, force: true });
    }
  });
});
