// @effect-diagnostics nodeBuiltinImport:off -- Spawns mock agy binary from a temp directory.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "@effect/vitest";
import { ProviderDriverKind, ServerProviderSkill } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { upgradeDirectInstance } from "../../settings.ts";
import { type DirectEvent } from "../client.ts";
import { agyClient, buildAgyArgs, createAgyEventMapper, extractAgyWarningError } from "./client.ts";
import {
  parseAgyConversations,
  parseAgyModels,
  parseAgyUsage,
  readAgySkills,
  runAgyCommand,
} from "./profile.ts";

const ServerProviderSkills = Schema.Array(ServerProviderSkill);
const decodeSkills = Schema.decodeUnknownSync(ServerProviderSkills);
const encodeSkills = Schema.encodeSync(ServerProviderSkills);

describe("agy direct client", () => {
  it("parses agy models, usage buckets, and saved conversations", () => {
    const models = parseAgyModels(
      "Fetching available models...\ngemini-4-carbon-low\tGemini Carbon (Low)\ngemini-4-neon-high    Gemini Neon (High)\n",
    );
    expect(models).toEqual([
      { id: "gemini-4-carbon-low", label: "Gemini Carbon (Low)", isDefault: true },
      { id: "gemini-4-neon-high", label: "Gemini Neon (High)" },
    ]);

    const usage = parseAgyUsage(
      {
        command: {
          name: "usage",
          data: {
            groups: [
              {
                name: "Gemini Models",
                buckets: [
                  {
                    id: "gemini-5h",
                    name: "Five Hour Limit Remaining",
                    window: "5h",
                    remaining_fraction: 0.75,
                    reset_time: "2026-12-30T00:00:00Z",
                  },
                ],
              },
            ],
          },
        },
      },
      "2026-12-29T17:00:00.000Z",
    );
    expect(usage.windows).toEqual([
      {
        id: "gemini-5h",
        kind: "session",
        label: "Gemini Models · 5h",
        usedPercent: 25,
        resetsAt: "2026-12-30T00:00:00Z",
      },
    ]);

    const conversations = parseAgyConversations(
      "6dada431-d7fe-4eaa-865a-2f35cb9e354f  40.6 MB  2026-12-08 21:53  idle    Sample Title\n",
      "/workspace",
    );
    expect(conversations).toEqual([
      {
        sessionId: "6dada431-d7fe-4eaa-865a-2f35cb9e354f",
        title: "Sample Title",
        cwd: "/workspace",
        updatedAt: "2026-12-08T21:53:00",
      },
    ]);
  });

  it("maps verified stream-json events and turns hidden warning errors into failures", () => {
    const events: DirectEvent[] = [];
    const mapper = createAgyEventMapper((e) => events.push(e));
    mapper.handle({ event: "init", conversation_id: "conv-1" });
    mapper.handle({
      event: "step_update",
      step_update: {
        conversation_id: "conv-1",
        step_index: 1,
        state: "ACTIVE",
        step_type: "agent_response",
        text_delta: "OK",
      },
    });
    mapper.handle({
      event: "step_update",
      step_update: {
        conversation_id: "conv-1",
        step_index: 1,
        state: "DONE",
        step_type: "agent_response",
        text_delta: "\n",
      },
    });
    mapper.handle({
      event: "step_update",
      step_update: {
        conversation_id: "conv-1",
        step_index: 2,
        state: "ACTIVE",
        step_type: "tool_call",
        tool_name: "read_file",
        tool_input: { path: "a.ts" },
      },
    });
    mapper.handle({
      event: "step_update",
      step_update: {
        conversation_id: "conv-1",
        step_index: 2,
        state: "DONE",
        step_type: "tool_call",
        tool_output: "contents",
      },
    });
    mapper.handle({
      event: "result",
      result: { conversation_id: "conv-1", status: "SUCCESS", response: "OK\n" },
    });
    expect(events).toEqual([
      { kind: "bound", id: "conv-1" },
      { kind: "started", id: "conv-1" },
      { kind: "assistant", id: "step:1", text: "OK", partial: true },
      { kind: "assistant", id: "step:1", text: "OK\n", partial: false },
      {
        kind: "tool",
        id: "step:2",
        name: "read_file",
        input: { path: "a.ts" },
        status: "running",
      },
      {
        kind: "tool",
        id: "step:2",
        name: "read_file",
        input: { path: "a.ts" },
        output: "contents",
        status: "completed",
      },
      { kind: "end", status: "completed" },
    ]);

    expect(
      extractAgyWarningError(
        "⚠ failed to construct executor: unknown model key MODEL_PLACEHOLDER_M537",
      ),
    ).toContain("failed to construct executor");
    expect(extractAgyWarningError("⚠ please double-check this line")).toBeNull();

    const failEvents: DirectEvent[] = [];
    const failMapper = createAgyEventMapper((e) => failEvents.push(e));
    failMapper.handle({
      event: "result",
      result: {
        conversation_id: "conv-2",
        status: "SUCCESS",
        response: "⚠ Individual quota reached",
      },
    });
    expect(failEvents.at(-1)).toEqual({
      kind: "end",
      status: "failed",
      reason: "Individual quota reached",
    });
  });

  it("builds args for resume, full-access, mode, and schema and upgrades legacy wrappers", async () => {
    const args = buildAgyArgs({
      cwd: "/tmp",
      sessionId: "conv-1",
      runtimeMode: "full-access",
      outputSchema: { type: "object" },
      message: {
        id: "m1",
        text: "hello",
        files: [],
        selection: {
          instanceId: "antigravity" as never,
          model: "gemini-4-carbon-low",
          options: [
            { id: "mode", value: "plan" },
            { id: "effort", value: "high" },
          ],
        },
      },
      emit: () => undefined,
      signal: new AbortController().signal,
    });
    expect(args).toEqual([
      "--output-format",
      "stream-json",
      "--model",
      "gemini-4-carbon-low",
      "--effort",
      "high",
      "--mode",
      "plan",
      "--dangerously-skip-permissions",
      "--conversation",
      "conv-1",
      "--json-schema",
      '{"type":"object"}',
      "--print=hello",
    ]);

    const upgraded = upgradeDirectInstance({
      driver: ProviderDriverKind.make("acpRegistry"),
      enabled: true,
      config: {
        source: "local",
        commandPath: "/Users/example/bridges/agy-acp-skills",
        commandArgs: [],
      },
    });
    expect(upgraded.driver).toBe("agy");

    const tmp = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "agy-direct-"));
    try {
      const bin = NodePath.join(tmp, "agy");
      NodeFS.writeFileSync(
        bin,
        `#!${process.execPath}
if (process.argv.includes("--version")) {
  console.log("1.6.5");
  process.exit(0);
}
if (process.argv.includes("models")) {
  console.log("gemini-4-carbon-low\\tGemini Carbon (Low)");
  process.exit(0);
}
console.log(JSON.stringify({ event: "init", conversation_id: "conv-live" }));
console.log(JSON.stringify({ event: "result", result: { conversation_id: "conv-live", status: "SUCCESS", response: "OK" } }));
`,
        { mode: 0o755 },
      );
      const skillDir = NodePath.join(tmp, ".gemini", "config", "skills", "demo");
      const skillFile = NodePath.join(skillDir, "SKILL.md");
      NodeFS.mkdirSync(skillDir, { recursive: true });
      NodeFS.writeFileSync(skillFile, "---\ndescription: >\n  Demo agy skill\n---\n");
      const blankDescDir = NodePath.join(tmp, ".agents", "skills", "blank");
      const blankDescFile = NodePath.join(blankDescDir, "SKILL.md");
      NodeFS.mkdirSync(blankDescDir, { recursive: true });
      NodeFS.writeFileSync(blankDescFile, '---\ndescription: ""\n---\n');
      const skills = await readAgySkills(tmp);
      expect(skills).toEqual([
        { name: "blank", path: blankDescFile, enabled: true },
        { name: "demo", path: skillFile, enabled: true, description: "Demo agy skill" },
      ]);
      expect(decodeSkills(skills)).toEqual(skills);
      expect(encodeSkills(skills)).toEqual(skills);

      const client = agyClient({
        home: tmp,
        platform: NodePath.sep === "\\" ? "win32" : "darwin",
        env: {},
        config: { binaryPath: bin },
      });
      const catalog = await client.catalog(AbortSignal.timeout(5000));
      expect(catalog.version).toBe("1.6.5");
      expect(catalog.models).toEqual([
        { id: "gemini-4-carbon-low", label: "Gemini Carbon (Low)", isDefault: true },
      ]);
      const events: DirectEvent[] = [];
      await client.run({
        cwd: tmp,
        message: {
          id: "m1",
          text: "hi",
          files: [],
          selection: { instanceId: "antigravity" as never, model: "default" },
        },
        emit: (e) => events.push(e),
        signal: AbortSignal.timeout(5000),
      });
      expect(events).toEqual([
        { kind: "bound", id: "conv-live" },
        { kind: "started", id: "conv-live" },
        { kind: "assistant", id: "result", text: "OK", partial: false },
        { kind: "end", status: "completed" },
      ]);

      const slowBin = NodePath.join(tmp, "agy-slow");
      NodeFS.writeFileSync(slowBin, `#!${process.execPath}\nsetTimeout(() => {}, 5000);\n`, {
        mode: 0o755,
      });
      await expect(
        runAgyCommand(slowBin, ["models"], {}, AbortSignal.timeout(5000), 100),
      ).rejects.toMatchObject({ reason: "timeout" });
    } finally {
      NodeFS.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
