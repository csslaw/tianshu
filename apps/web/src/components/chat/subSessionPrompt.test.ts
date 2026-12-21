import { ProviderDriverKind, ProviderInstanceId, type ServerProvider } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  defaultSubSessionModel,
  rankSubSessionAgents,
  subSessionAgents,
  subSessionOptions,
  subSessionPrompt,
} from "./subSessionPrompt";

const provider = (id: string, overrides: Partial<ServerProvider> = {}): ServerProvider => ({
  instanceId: ProviderInstanceId.make(id),
  driver: ProviderDriverKind.make("acpRegistry"),
  enabled: true,
  installed: true,
  version: null,
  status: "ready",
  auth: { status: "unknown" },
  checkedAt: "2026-11-22T00:00:00.000Z",
  models: [
    { slug: "a", name: "A", isCustom: false, capabilities: null },
    { slug: "b", name: "B", isCustom: false, isDefault: true, capabilities: null },
  ],
  slashCommands: [],
  skills: [],
  ...overrides,
});

describe("subSessionPrompt", () => {
  it("asks the thread's agent to delegate the task verbatim to the chosen agent and model", () => {
    const text = subSessionPrompt({
      instanceId: "zcode",
      model: "GLM-5.1",
      title: " Review ",
      task: "  Read the README.\n",
    });
    expect(text).toContain("delegate_task");
    expect(text).toContain('- target: {"providerInstanceId":"zcode","model":"GLM-5.1"}');
    expect(text).toContain("- title: Review");
    expect(text.endsWith("<task>\nRead the README.\n</task>")).toBe(true);
    expect(
      subSessionPrompt({ instanceId: "dsh", model: null, title: "", task: "x" }),
    ).not.toContain("title:");
  });

  it("offers only agents that can run and picks the default model", () => {
    const agents = subSessionAgents([
      provider("zcode"),
      provider("off", { enabled: false }),
      provider("broken", { status: "error" }),
      provider("empty", { models: [] }),
    ]);
    expect(agents.map((agent) => agent.instanceId)).toEqual(["zcode"]);
    expect(defaultSubSessionModel(agents[0])).toBe("b");
    expect(defaultSubSessionModel(undefined)).toBeNull();
  });
});

describe("rankSubSessionAgents", () => {
  const now = Date.parse("2026-11-23T00:00:00.000Z");
  const week = (used: number, resetsInHours: number) => ({
    checkedAt: "2026-11-23T00:00:00.000Z",
    windows: [
      {
        id: "week",
        kind: "weekly" as const,
        label: "Weekly",
        usedPercent: used,
        windowDurationMins: 7 * 24 * 60,
        resetsAt: new Date(now + resetsInHours * 3_600_000).toISOString(),
      },
    ],
  });

  it("puts plenty left with a reset coming soon first, and unread agents last", () => {
    const ranked = rankSubSessionAgents(
      [
        provider("unread"),
        provider("fresh-week", { usageLimits: week(10, 160) }),
        provider("expiring", { usageLimits: week(30, 6) }),
        provider("drained", { usageLimits: week(97, 2) }),
      ],
      now,
    );
    expect(ranked.map((entry) => entry.provider.instanceId)).toEqual([
      "expiring",
      "fresh-week",
      "unread",
      "drained",
    ]);
    expect(ranked.map((entry) => entry.recommended)).toEqual([true, false, false, false]);
    expect(ranked[0]?.remaining).toBe(70);
  });

  it("treats a window whose reset has passed as full", () => {
    const [entry] = rankSubSessionAgents([provider("reset", { usageLimits: week(99, -1) })], now);
    expect(entry?.remaining).toBe(100);
  });
});

describe("subSessionOptions", () => {
  const claude = provider("claudeAgent", {
    models: [
      {
        slug: "claude-opus-4-6",
        name: "Claude Opus",
        isCustom: false,
        capabilities: {
          optionDescriptors: [
            {
              id: "effort",
              label: "Thinking level",
              type: "select",
              options: [
                { id: "medium", label: "Medium" },
                { id: "high", label: "High" },
              ],
            },
            {
              id: "fast",
              label: "Fast mode",
              type: "boolean",
            },
          ],
        },
      },
      {
        slug: "claude-haiku-4-5",
        name: "Claude Haiku",
        isCustom: false,
        capabilities: {
          optionDescriptors: [
            {
              id: "effort",
              label: "Thinking level",
              type: "select",
              options: [{ id: "low", label: "Low" }],
            },
          ],
        },
      },
    ],
  });
  const antigravity = provider("antigravity", {
    models: [
      {
        slug: "gemini-helium",
        name: "Gemini Helium",
        isCustom: false,
        capabilities: {
          optionDescriptors: [
            {
              id: "mode",
              label: "Mode",
              type: "select",
              options: [{ id: "agent", label: "Agent" }],
            },
            {
              id: "thought_level",
              label: "Thought level",
              type: "select",
              role: "reasoning",
              options: [
                { id: "low", label: "Low" },
                { id: "high", label: "High" },
              ],
            },
          ],
        },
      },
    ],
  });
  const plain = provider("plain", {
    models: [{ slug: "default", name: "Default", isCustom: false, capabilities: null }],
  });

  it("drops the original agent's options when switching to another agent", () => {
    const initial = {
      instanceId: "claudeAgent",
      model: "claude-opus-4-6",
      options: [
        { id: "effort", value: "high" },
        { id: "fast", value: true },
      ],
      title: "",
      task: "Check logs",
    };
    expect(
      subSessionOptions({
        initial,
        provider: antigravity,
        model: "gemini-helium",
        effort: "high",
      }),
    ).toEqual([{ id: "thought_level", value: "high" }]);
    expect(
      subSessionOptions({
        initial,
        provider: plain,
        model: "default",
        effort: null,
      }),
    ).toEqual([]);
  });

  it("preserves supported non-reasoning options on the same agent and model, and drops unsupported ones on model change", () => {
    const initial = {
      instanceId: "claudeAgent",
      model: "claude-opus-4-6",
      options: [
        { id: "effort", value: "medium" },
        { id: "fast", value: true },
      ],
      title: "",
      task: "Check logs",
    };
    expect(
      subSessionOptions({
        initial,
        provider: claude,
        model: "claude-opus-4-6",
        effort: "high",
      }),
    ).toEqual([
      { id: "fast", value: true },
      { id: "effort", value: "high" },
    ]);
    expect(
      subSessionOptions({
        initial,
        provider: claude,
        model: "claude-haiku-4-5",
        effort: "low",
      }),
    ).toEqual([{ id: "effort", value: "low" }]);
  });
});
