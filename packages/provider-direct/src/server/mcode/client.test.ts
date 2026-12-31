// @effect-diagnostics nodeBuiltinImport:off -- Spawns mock mcode binary and reads temp skill fixtures.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "@effect/vitest";
import { ProviderDriverKind, ServerProviderSkill } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { upgradeDirectInstance } from "../../settings.ts";
import { buildMcodeArgs, createMcodeEventMapper, mcodeClient } from "./client.ts";
import { parseMcodeConfig, readMcodeSkills } from "./profile.ts";

const ServerProviderSkills = Schema.Array(ServerProviderSkill);
const decodeSkills = Schema.decodeUnknownSync(ServerProviderSkills);
const encodeSkills = Schema.encodeSync(ServerProviderSkills);
import type { DirectEvent } from "../client.ts";

describe("mcode direct client", () => {
  it("parses defaultModel, models, context limits, and thinking variants from config.yaml", () => {
    const parsed = parseMcodeConfig(`
defaultModel: minimax/MiniMax-M4
provider:
  minimax:
    name: MiniMax
    models:
      MiniMax-M4:
        name: M4
        limit:
          context: 512000
          output: 128000
        variants:
          none-thinking:
            thinking:
              type: disabled
          thinking:
            thinking:
              type: adaptive
`);
    expect(parsed.defaultModel).toBe("minimax/MiniMax-M4");
    expect(parsed.models).toEqual([
      {
        id: "minimax/MiniMax-M4",
        label: "M4",
        isDefault: true,
        contextWindow: 512000,
        efforts: ["none-thinking", "thinking"],
        defaultEffort: "none-thinking",
      },
    ]);
  });

  it("maps schemaVersion 1 stream-json events without duplicating streamed deltas", () => {
    const events: DirectEvent[] = [];
    const mapper = createMcodeEventMapper((event) => events.push(event));
    mapper.handle({ schemaVersion: 1, type: "exec.started", sessionId: "mvs_123" });
    mapper.handle({ schemaVersion: 1, type: "turn.started", sessionId: "mvs_123", turnId: "t1" });
    mapper.handle({
      schemaVersion: 1,
      type: "item.started",
      item: { id: "m1:reasoning", type: "reasoning", contentDelta: "Think" },
    });
    mapper.handle({
      schemaVersion: 1,
      type: "item.completed",
      item: { id: "m1:reasoning", type: "reasoning", content: "Think" },
    });
    mapper.handle({
      schemaVersion: 1,
      type: "item.started",
      item: { id: "m1:message", type: "agent_message", contentDelta: "Hello" },
    });
    mapper.handle({
      schemaVersion: 1,
      type: "item.updated",
      item: { id: "m1:message", type: "agent_message", contentDelta: "\n" },
    });
    mapper.handle({
      schemaVersion: 1,
      type: "item.completed",
      item: { id: "m1:message", type: "agent_message", content: "Hello\n" },
    });
    mapper.handle({
      schemaVersion: 1,
      type: "item.started",
      item: {
        id: "m1:tool:0",
        type: "tool_call",
        toolCall: { name: "read_file", input: { path: "README.md" } },
      },
    });
    mapper.handle({
      schemaVersion: 1,
      type: "item.completed",
      item: {
        id: "m1:tool:0",
        type: "tool_call",
        toolCall: { output: "ok" },
      },
    });
    mapper.handle({
      schemaVersion: 1,
      type: "exec.completed",
      result: { status: "succeeded", usage: { totalTokens: 4321 } },
    });
    expect(events).toEqual([
      { kind: "bound", id: "mvs_123" },
      { kind: "started", id: "t1" },
      { kind: "reasoning", id: "m1:reasoning", text: "Think", partial: true },
      { kind: "reasoning", id: "m1:reasoning", text: "Think", partial: false },
      { kind: "assistant", id: "m1:message", text: "Hello", partial: true },
      { kind: "assistant", id: "m1:message", text: "Hello\n", partial: true },
      { kind: "assistant", id: "m1:message", text: "Hello\n", partial: false },
      {
        kind: "tool",
        id: "m1:tool:0",
        name: "read_file",
        input: { path: "README.md" },
        status: "running",
      },
      {
        kind: "tool",
        id: "m1:tool:0",
        name: "read_file",
        input: { path: "README.md" },
        output: "ok",
        status: "completed",
      },
      { kind: "context", used: 4321 },
      { kind: "end", status: "completed" },
    ]);
  });

  it("builds exec args for resume, full-access, files, and output schema", () => {
    const args = buildMcodeArgs({
      cwd: "/workspace",
      sessionId: "mvs_abc",
      runtimeMode: "full-access",
      outputSchema: { type: "object" },
      message: {
        id: "msg-1",
        text: "go",
        files: [
          { name: "a.txt", mime: "text/plain", bytes: new Uint8Array([1]), path: "/tmp/a.txt" },
        ],
        selection: {
          instanceId: "mcode" as never,
          model: "minimax/MiniMax-M4",
          options: [{ id: "effort", value: "thinking" }],
        },
      },
      emit: () => undefined,
      signal: new AbortController().signal,
    });
    expect(args).toContain("--session");
    expect(args).toContain("mvs_abc");
    expect(args).toContain("--permission");
    expect(args).toContain("full");
    expect(args).toContain("--model");
    expect(args).toContain("minimax/MiniMax-M4");
    expect(args).toContain("--effort");
    expect(args).toContain("thinking");
    expect(args).toContain("--file");
    expect(args).toContain("/tmp/a.txt");
    expect(args).toContain("--output-schema");
  });

  it("runs a mocked mcode binary end-to-end and upgrades legacy mcode acp config", async () => {
    const tmp = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "mcode-direct-"));
    try {
      const bin = NodePath.join(tmp, "mcode");
      NodeFS.writeFileSync(
        bin,
        `#!${process.execPath}
if (process.argv.includes("--version")) {
  console.log("0.8.9");
  process.exit(0);
}
console.log(JSON.stringify({ schemaVersion: 1, type: "exec.started", sessionId: "mvs_test" }));
console.log(JSON.stringify({ schemaVersion: 1, type: "turn.started", turnId: "t1" }));
console.log(JSON.stringify({ schemaVersion: 1, type: "item.completed", item: { id: "a1", type: "agent_message", content: "Done" } }));
console.log(JSON.stringify({ schemaVersion: 1, type: "exec.completed", result: { status: "succeeded" } }));
`,
        { mode: 0o755 },
      );
      const skillDir = NodePath.join(tmp, "skills", "demo");
      const skillFile = NodePath.join(skillDir, "SKILL.md");
      NodeFS.mkdirSync(skillDir, { recursive: true });
      NodeFS.writeFileSync(skillFile, "---\ndescription: Demo skill\n---\n");
      const skills = await readMcodeSkills(tmp);
      expect(skills).toEqual([
        { name: "demo", path: skillFile, enabled: true, description: "Demo skill" },
      ]);
      expect(decodeSkills(skills)).toEqual(skills);
      expect(encodeSkills(skills)).toEqual(skills);

      const client = mcodeClient({
        home: tmp,
        platform: NodePath.sep === "\\" ? "win32" : "darwin",
        env: { MCODE_HOME: tmp },
        config: { binaryPath: bin },
      });
      const events: DirectEvent[] = [];
      await client.run({
        cwd: tmp,
        message: {
          id: "m1",
          text: "ping",
          files: [],
          selection: { instanceId: "mcode" as never, model: "default" },
        },
        emit: (e) => events.push(e),
        signal: AbortSignal.timeout(5000),
      });
      expect(events.at(-1)).toEqual({ kind: "end", status: "completed" });
      expect(events.some((e) => e.kind === "assistant" && e.text === "Done")).toBe(true);

      const upgraded = upgradeDirectInstance({
        driver: ProviderDriverKind.make("acpRegistry"),
        enabled: true,
        config: {
          source: "local",
          commandPath: "/usr/bin/env",
          commandArgs: ["MCODE_DISABLE_TELEMETRY=1", "DO_NOT_TRACK=1", bin, "acp"],
        },
      });
      expect(upgraded.driver).toBe("mcode");
      expect(upgraded.config).toEqual({ binaryPath: bin });
    } finally {
      NodeFS.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
