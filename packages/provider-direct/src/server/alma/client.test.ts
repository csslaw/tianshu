// @effect-diagnostics nodeBuiltinImport:off -- Spins up a local loopback HTTP server to verify AlmaHost reuse and catalog parsing.
import * as NodeHttp from "node:http";
import { describe, expect, it } from "@effect/vitest";
import { ServerProviderSkill } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import type { DirectEvent } from "../client.ts";
import { almaClient, createAlmaEventMapper, parseAlmaCatalog } from "./client.ts";
import { AlmaHost } from "./host.ts";

const ServerProviderSkills = Schema.Array(ServerProviderSkill);
const decodeSkills = Schema.decodeUnknownSync(ServerProviderSkills);
const encodeSkills = Schema.encodeSync(ServerProviderSkills);

describe("alma direct client", () => {
  it("parses Alma models, default model, and skills into a DirectCatalog", () => {
    const catalog = parseAlmaCatalog(
      {
        data: [
          {
            providerId: "p1",
            providerName: "magpie",
            id: "auto/deepseek-v4.1-flash",
            name: "DeepSeek Flash",
            capabilities: { contextWindow: 1000000, reasoningLevels: ["low", "high"] },
          },
          {
            providerId: "p2",
            providerName: "OpenAI",
            id: "gpt-6.3",
            name: "GPT 6.3",
            capabilities: { contextWindow: 400000 },
          },
        ],
      },
      { chat: { defaultModel: "p2:gpt-6.3" } },
      {
        skills: [
          { name: "$brainstorming", description: "Plan before coding" },
          {
            name: "review",
            path: "/skills/review/SKILL.md",
            enabled: false,
            description: "  Review code  ",
          },
        ],
      },
      "0.4.3188",
    );
    expect(catalog.version).toBe("0.4.3188");
    expect(catalog.models).toEqual([
      {
        id: "p1:auto/deepseek-v4.1-flash",
        label: "DeepSeek Flash · magpie",
        contextWindow: 1000000,
        efforts: ["low", "high"],
        defaultEffort: "low",
      },
      {
        id: "p2:gpt-6.3",
        label: "GPT 6.3 · OpenAI",
        isDefault: true,
        contextWindow: 400000,
        efforts: ["off", "low", "medium", "high", "xhigh", "max"],
        defaultEffort: "medium",
      },
    ]);
    expect(catalog.skills).toEqual([
      {
        name: "brainstorming",
        path: "alma://skills/brainstorming",
        enabled: true,
        description: "Plan before coding",
      },
      {
        name: "review",
        path: "/skills/review/SKILL.md",
        enabled: false,
        description: "Review code",
      },
    ]);
    expect(decodeSkills(catalog.skills)).toEqual(catalog.skills);
    expect(encodeSkills(catalog.skills ?? [])).toEqual(catalog.skills);
  });

  it("maps Alma message_delta, tool outputs, context updates, and terminal events", () => {
    const events: DirectEvent[] = [];
    const mapper = createAlmaEventMapper("t1", (event) => events.push(event));

    // Ignore events from other threads
    expect(
      mapper.handle({
        type: "message_delta",
        data: {
          threadId: "other",
          messageId: "m0",
          deltas: [{ type: "text_append", partIndex: 0, text: "skip" }],
        },
      }),
    ).toBe("continue");

    mapper.handle({
      type: "message_delta",
      data: {
        threadId: "t1",
        messageId: "m1",
        deltas: [
          {
            type: "part_add",
            partIndex: 0,
            part: { type: "reasoning", text: "", state: "streaming" },
          },
          { type: "text_append", partIndex: 0, partType: "reasoning", text: "Think" },
          { type: "part_add", partIndex: 1, part: { type: "text", text: "", state: "streaming" } },
          { type: "text_append", partIndex: 1, partType: "text", text: "Hi" },
          { type: "text_append", partIndex: 1, partType: "text", text: " there" },
          { type: "text_done", partIndex: 1, partType: "text" },
          {
            type: "part_add",
            partIndex: 2,
            part: {
              type: "tool-Read",
              toolCallId: "tc1",
              input: { path: "a.ts" },
              state: "input-available",
            },
          },
          { type: "tool_output_streaming", partIndex: 2, stream: "con" },
          { type: "tool_output_streaming", partIndex: 2, stream: "tents" },
          { type: "tool_output_set", partIndex: 2, output: "contents", state: "output-available" },
        ],
      },
    });
    mapper.handle({
      type: "context_usage_update",
      data: { threadId: "t1", usedTokens: 4000, maxTokens: 200000 },
    });
    expect(mapper.handle({ type: "generation_completed", data: { threadId: "t1" } })).toBe(
      "completed",
    );
    expect(mapper.streamedAssistant).toBe(true);
    expect(events).toEqual([
      { kind: "reasoning", id: "m1:0", text: "Think", partial: true },
      { kind: "assistant", id: "m1:1", text: "Hi", partial: true },
      { kind: "assistant", id: "m1:1", text: "Hi there", partial: true },
      { kind: "assistant", id: "m1:1", text: "Hi there", partial: false },
      { kind: "tool", id: "tc1", name: "Read", input: { path: "a.ts" }, status: "running" },
      {
        kind: "tool",
        id: "tc1",
        name: "Read",
        input: { path: "a.ts" },
        output: "con",
        status: "running",
      },
      {
        kind: "tool",
        id: "tc1",
        name: "Read",
        input: { path: "a.ts" },
        output: "contents",
        status: "running",
      },
      {
        kind: "tool",
        id: "tc1",
        name: "Read",
        input: { path: "a.ts" },
        output: "contents",
        status: "completed",
      },
      { kind: "context", used: 4000, window: 200000 },
    ]);

    const errEvents: DirectEvent[] = [];
    const errMapper = createAlmaEventMapper("t2", (event) => errEvents.push(event));
    expect(errMapper.handle({ type: "generation_stopped", data: { threadId: "t2" } })).toBe(
      "stopped",
    );
    const failMapper = createAlmaEventMapper("t3", (event) => errEvents.push(event));
    expect(
      failMapper.handle({ type: "generation_error", data: { threadId: "t3", error: "boom" } }),
    ).toBe("failed");
    expect(errEvents).toEqual([{ kind: "end", status: "failed", reason: "boom" }]);
  });

  it("seeds initial assistant text from message_added and tracks per-message part indices", () => {
    const events: DirectEvent[] = [];
    const mapper = createAlmaEventMapper("t1", (event) => events.push(event));

    // Ignore user messages and subagent broadcasts.
    mapper.handle({
      type: "message_added",
      data: {
        id: "u1",
        threadId: "t1",
        message: { id: "u1", role: "user", parts: [{ type: "text", text: "ignore user" }] },
      },
    });
    mapper.handle({
      type: "message_added",
      data: {
        id: "sub1",
        threadId: "t1",
        parentToolCallId: "tc-parent",
        message: { id: "sub1", role: "assistant", parts: [{ type: "text", text: "ignore sub" }] },
      },
    });

    // Assistant snapshot with first token already present.
    mapper.handle({
      type: "message_added",
      data: {
        id: "m1",
        threadId: "t1",
        message: {
          id: "m1",
          role: "assistant",
          parts: [{ type: "step-start" }, { type: "text", text: "你", state: "streaming" }],
        },
      },
    });
    // Duplicate part_add for already-seeded partIndex must not wipe or duplicate text.
    mapper.handle({
      type: "message_delta",
      data: {
        threadId: "t1",
        messageId: "m1",
        deltas: [
          {
            type: "part_add",
            partIndex: 1,
            part: { type: "text", text: "", state: "streaming" },
          },
          { type: "text_append", partIndex: 1, partType: "text", text: "好，复核完成" },
          { type: "text_done", partIndex: 1, partType: "text" },
        ],
      },
    });
    // Single-shot completed message_added with no message_delta.
    mapper.handle({
      type: "message_added",
      data: {
        id: "m2",
        threadId: "t1",
        message: {
          id: "m2",
          role: "assistant",
          parts: [{ type: "step-start" }, { type: "text", text: "好的", state: "done" }],
        },
      },
    });
    // Missing partIndex on a new message starts at 0, not global partMeta.size.
    mapper.handle({
      type: "message_delta",
      data: {
        threadId: "t1",
        messageId: "m3",
        deltas: [
          {
            type: "part_add",
            part: { type: "text", text: "第三段", state: "done" },
          },
        ],
      },
    });

    expect(mapper.streamedAssistant).toBe(true);
    expect(events).toEqual([
      { kind: "assistant", id: "m1:1", text: "你", partial: true },
      { kind: "assistant", id: "m1:1", text: "你好，复核完成", partial: true },
      { kind: "assistant", id: "m1:1", text: "你好，复核完成", partial: false },
      { kind: "assistant", id: "m2:1", text: "好的", partial: false },
      { kind: "assistant", id: "m3:0", text: "第三段", partial: false },
    ]);
  });

  it("accumulates streamed tool_input_append deltas and keeps finalized tool_output_set input", () => {
    const events: DirectEvent[] = [];
    const mapper = createAlmaEventMapper("t1", (event) => events.push(event));

    mapper.handle({
      type: "message_delta",
      data: {
        threadId: "t1",
        messageId: "m1",
        deltas: [
          {
            type: "part_add",
            partIndex: 0,
            part: {
              type: "tool-Skill",
              toolCallId: "tc-skill",
              input: {},
              state: "input-streaming",
            },
          },
          {
            type: "tool_input_append",
            partIndex: 0,
            inputKey: "skill",
            text: "litigation-",
          },
          {
            type: "tool_input_append",
            partIndex: 0,
            inputKey: "skill",
            text: "application",
          },
          {
            type: "tool_output_set",
            partIndex: 0,
            output: "loaded",
            state: "output-available",
          },
          {
            type: "part_add",
            partIndex: 1,
            part: {
              type: "tool-Read",
              toolCallId: "tc-read",
              input: {},
              state: "input-streaming",
            },
          },
          {
            type: "tool_output_set",
            partIndex: 1,
            input: { file_path: "/tmp/a.txt" },
            output: "ok",
            state: "output-available",
          },
        ],
      },
    });

    expect(events).toEqual([
      { kind: "tool", id: "tc-skill", name: "Skill", input: {}, status: "running" },
      {
        kind: "tool",
        id: "tc-skill",
        name: "Skill",
        input: { skill: "litigation-" },
        status: "running",
      },
      {
        kind: "tool",
        id: "tc-skill",
        name: "Skill",
        input: { skill: "litigation-application" },
        status: "running",
      },
      {
        kind: "tool",
        id: "tc-skill",
        name: "Skill",
        input: { skill: "litigation-application" },
        output: "loaded",
        status: "completed",
      },
      { kind: "tool", id: "tc-read", name: "Read", input: {}, status: "running" },
      {
        kind: "tool",
        id: "tc-read",
        name: "Read",
        input: { file_path: "/tmp/a.txt" },
        output: "ok",
        status: "completed",
      },
    ]);
  });

  it("reuses an already running Alma HTTP server for catalog, list, and history", async () => {
    const server = NodeHttp.createServer((req, res) => {
      res.setHeader("Content-Type", "application/json");
      if (req.url === "/api/health") {
        res.end(JSON.stringify({ status: "ok", version: "0.4.3188" }));
      } else if (req.url === "/api/models") {
        res.end(
          JSON.stringify({
            data: [{ providerId: "p1", providerName: "magpie", id: "m1", name: "Model 1" }],
          }),
        );
      } else if (req.url === "/api/settings") {
        res.end(JSON.stringify({ chat: { defaultModel: "p1:m1" } }));
      } else if (req.url === "/api/skills") {
        res.end(JSON.stringify({ skills: [] }));
      } else if (req.url === "/api/workspaces") {
        res.end(JSON.stringify([{ id: "w1", path: "/demo/proj" }]));
      } else if (req.url === "/api/threads") {
        res.end(
          JSON.stringify([
            {
              id: "t1",
              title: "Hello",
              workspaceId: "w1",
              model: "p1:m1",
              updatedAt: "2026-12-30T01:00:00Z",
            },
          ]),
        );
      } else if (req.url === "/api/threads/t1/messages") {
        res.end(
          JSON.stringify([
            {
              id: "msg1",
              createdAt: "2026-12-30T01:00:00Z",
              message: { role: "user", parts: [{ type: "text", text: "Hi" }] },
            },
            {
              id: "msg2",
              createdAt: "2026-12-30T01:00:01Z",
              message: {
                role: "assistant",
                parts: [
                  { type: "reasoning", text: "Step" },
                  { type: "text", text: "Hello!" },
                ],
              },
            },
          ]),
        );
      } else {
        res.statusCode = 404;
        res.end("{}");
      }
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;
    const options = {
      home: "/tmp",
      platform: "darwin" as const,
      env: {},
      config: { url: `http://127.0.0.1:${port}` },
    };
    const host = new AlmaHost(options);
    const client = almaClient(options, host);
    const signal = new AbortController().signal;
    try {
      const cat = await client.catalog(signal);
      expect(cat.version).toBe("0.4.3188");
      expect(cat.models[0]?.id).toBe("p1:m1");
      expect(await client.list("/demo/proj", signal)).toEqual([
        {
          sessionId: "t1",
          title: "Hello",
          cwd: "/demo/proj",
          model: "p1:m1",
          updatedAt: "2026-12-30T01:00:00Z",
        },
      ]);
      expect(await client.history("t1", "/demo/proj", signal)).toEqual([
        { id: "msg1", role: "user", text: "Hi", at: "2026-12-30T01:00:00Z" },
        { id: "msg2:r", role: "reasoning", text: "Step", at: "2026-12-30T01:00:01Z" },
        { id: "msg2", role: "assistant", text: "Hello!", at: "2026-12-30T01:00:01Z" },
      ]);
    } finally {
      client.dispose?.();
      host.dispose();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
