// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect, it } from "@effect/vitest";
import {
  parseAgyModelsOutput,
  parseClaudeSettingsModels,
  parseCodexCatalog,
  parseGrokCatalog,
  parseOpencodeModelsOutput,
  parsePiModelsOutput,
} from "./herdrCatalog.ts";
import { describeSlashFile, listHerdrCommands } from "./herdrCommands.ts";

it("parses Claude aliases with Magpie overrides, Codex catalog, and Grok catalog", () => {
  const claude = parseClaudeSettingsModels({
    model: "opus",
    effortLevel: "high",
    env: {
      ANTHROPIC_DEFAULT_OPUS_MODEL: "auto/claude-opus-5-6",
      ANTHROPIC_DEFAULT_OPUS_MODEL_NAME: "Opus 5.6 (Magpie)",
    },
  });
  expect(claude.defaultModel).toBe("opus");
  expect(claude.defaultEffort).toBe("high");
  expect(claude.models.find((m) => m.id === "opus")?.label).toBe("Opus 5.6 (Magpie)");

  const codex = parseCodexCatalog(
    {
      models: [
        {
          slug: "gpt-6.3-astra",
          display_name: "GPT-6.3-Astra",
          supported_reasoning_levels: [{ effort: "low" }, { effort: "high" }],
          default_reasoning_level: "high",
        },
      ],
    },
    'model = "gpt-6.3-astra"\nmodel_reasoning_effort = "medium"\n',
  );
  expect(codex.defaultModel).toBe("gpt-6.3-astra");
  expect(codex.defaultEffort).toBe("medium");
  expect(codex.models[0]).toMatchObject({
    id: "gpt-6.3-astra",
    label: "GPT-6.3-Astra",
    efforts: ["low", "high"],
  });

  const grok = parseGrokCatalog(
    {
      models: {
        "grok-4.7": {
          info: {
            id: "grok-4.7",
            name: "Grok 4.7",
            reasoning_efforts: [
              { id: "low", default: false },
              { id: "high", default: true },
              { id: "xhigh", default: false },
            ],
          },
        },
      },
    },
    'model = "grok-4.7"\nreasoning_effort = "xhigh"\n',
  );
  expect(grok.defaultModel).toBe("grok-4.7");
  expect(grok.defaultEffort).toBe("xhigh");
  expect(grok.models[0]).toMatchObject({
    id: "grok-4.7",
    label: "Grok 4.7",
    efforts: ["low", "high", "xhigh"],
    defaultEffort: "high",
  });
});

it("parses agy, opencode, and pi CLI model listings cleanly", () => {
  const agy = parseAgyModelsOutput(
    "Fetching available models...\ngemini-4-neon-high\tGemini Neon (High)\ngemini-pro-orchestrator-neon\tOrchestrator (Neon)\n",
  );
  expect(agy[0]).toEqual({
    id: "gemini-4-neon-high",
    label: "Gemini Neon (High)",
    efforts: [],
  });
  expect(agy[1]?.efforts?.length).toBeGreaterThan(0);

  const opencode = parseOpencodeModelsOutput(
    "opencode/deepseek-v4.1-flash-free\nanthropic/claude-sonnet-5\n",
  );
  expect(opencode.map((m) => [m.id, m.group])).toEqual([
    ["opencode/deepseek-v4.1-flash-free", "opencode"],
    ["anthropic/claude-sonnet-5", "anthropic"],
  ]);

  const pi = parsePiModelsOutput(
    "provider  model                     context  max-out  thinking  images\n" +
      "magpie    auto/deepseek-v4.1-flash  512K     393.2K   yes       yes\n" +
      "magpie    grok/grok-4.7@500k        500K     16.4K    no        yes\n",
  );
  expect(pi.map((m) => [m.id, m.efforts?.length ?? 0])).toEqual([
    ["auto/deepseek-v4.1-flash", 7],
    ["grok/grok-4.7@500k", 0],
  ]);
});

it("discovers built-in commands, custom markdown commands, and skills without exposing bodies", async () => {
  const root = await NodeFSP.realpath(
    await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "ts-herdr-cmd-")),
  );
  try {
    const sessionHome = NodePath.join(root, "claude-home");
    const cwd = NodePath.join(root, "proj");
    await NodeFSP.mkdir(NodePath.join(sessionHome, "commands"), { recursive: true });
    await NodeFSP.mkdir(NodePath.join(cwd, ".claude", "skills", "deploy"), { recursive: true });
    await NodeFSP.writeFile(
      NodePath.join(sessionHome, "commands", "lint.md"),
      "---\ndescription: Run repo linter\nargument-hint: <path>\n---\nSECRET BODY\n",
    );
    await NodeFSP.writeFile(
      NodePath.join(cwd, ".claude", "skills", "deploy", "SKILL.md"),
      "---\nname: deploy\ndescription: Ship current branch\n---\nSECRET BODY\n",
    );
    expect(describeSlashFile("---\ndescription: Quick check\n---\nBody")).toEqual({
      name: undefined,
      description: "Quick check",
    });
    const list = listHerdrCommands({ agent: "claude", sessionHome, cwd, home: root, now: 1_000 });
    expect(list.some((c) => c.name === "model" && c.source === "builtin")).toBe(true);
    expect(list.find((c) => c.name === "lint")).toEqual({
      name: "lint",
      description: "Run repo linter",
      hint: "<path>",
      source: "command",
    });
    expect(list.find((c) => c.name === "deploy")).toEqual({
      name: "deploy",
      description: "Ship current branch",
      source: "skill",
    });
    expect(JSON.stringify(list)).not.toContain("SECRET BODY");
  } finally {
    await NodeFSP.rm(root, { recursive: true, force: true });
  }
});
