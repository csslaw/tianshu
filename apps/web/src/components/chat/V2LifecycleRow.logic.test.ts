import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { modelSwitchModelLabels, subagentResumedSince } from "./V2LifecycleRow.logic";

const failedAt = "2026-10-09T12:21:00.000Z";
const beforeFailure = DateTime.makeUnsafe("2026-10-09T12:05:00.000Z");
const afterFailure = DateTime.makeUnsafe("2026-10-09T12:48:00.000Z");

describe("subagentResumedSince", () => {
  it("is true while it runs even when the notification was delivered after the resume", () => {
    expect(
      subagentResumedSince(
        { status: "running", startedAt: afterFailure },
        "2026-10-09T12:50:00.000Z",
      ),
    ).toBe(true);
  });

  // regression: #18099 a resumed subagent's old failure notification row showed failed instead of resumed
  it("is true once a run started after the notification has settled", () => {
    expect(subagentResumedSince({ status: "completed", startedAt: afterFailure }, failedAt)).toBe(
      true,
    );
  });

  it("is false for the run the notification reported on", () => {
    expect(subagentResumedSince({ status: "failed", startedAt: beforeFailure }, failedAt)).toBe(
      false,
    );
  });
});

describe("modelSwitchModelLabels", () => {
  const side = (slug: string, name: string | null = null) => ({ slug, name });

  it.each([
    [
      "uses the catalog names",
      side("a/m1", "Model One"),
      side("a/m2", "Model Two"),
      ["Model One", "Model Two"],
    ],
    [
      "drops the routing prefix of unlisted models",
      side("auto/deepseek-v4.1-flash"),
      side("zuoke-gpt/gpt-6.3-astra"),
      ["deepseek-v4.1-flash", "gpt-6.3-astra"],
    ],
    [
      "drops a backslash route",
      side("builtin:coding-plan\\GLM-5.4"),
      side("magpie\\group/glm-5.4"),
      ["GLM-5.4", "glm-5.4"],
    ],
    [
      "leaves a bare slug alone",
      side("claude-opus-5-5"),
      side("claude-sonnet-5-5"),
      ["claude-opus-5-5", "claude-sonnet-5-5"],
    ],
    [
      "mixes a catalog name with an unlisted slug",
      side("a/m1", "Model One"),
      side("x/m2"),
      ["Model One", "m2"],
    ],
    [
      "keeps each route when the model names collide",
      side("zuoke-6-3-astra/gpt-6.3-astra"),
      side("zuoke-gpt/gpt-6.3-astra"),
      ["gpt-6.3-astra (zuoke-6-3-astra)", "gpt-6.3-astra (zuoke-gpt)"],
    ],
    [
      "falls back to the whole slug when nothing follows the separator",
      side("route/"),
      side("other/m"),
      ["route/", "m"],
    ],
  ])("%s", (_name, from, to, expected) => {
    expect(modelSwitchModelLabels(from, to)).toEqual(expected);
  });
});
