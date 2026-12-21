import { describe, expect, it } from "vite-plus/test";

import {
  parseSubSessionPrompt,
  subSessionPrompt,
  subSessionPromptApproves,
} from "./subSessionPrompt.ts";

describe("sub-session prompt", () => {
  const task = "Read the server log and list the errors.\nKeep it short.";
  const text = subSessionPrompt({
    instanceId: "zcode",
    model: "GLM-5.4",
    options: [{ id: "effort", value: "high" }],
    title: "Check the logs",
    task: "Read the server log and list the errors.\nKeep it short.",
  });

  it("reads back the agent and task the form wrote", () => {
    expect(parseSubSessionPrompt(text)).toEqual({
      providerInstanceId: "zcode",
      task: "Read the server log and list the errors.\nKeep it short.",
    });
    expect(parseSubSessionPrompt("Please start a sub-session for the logs.")).toBeUndefined();
  });

  it("reads the form back only when the message starts with it", () => {
    // A room hands a member what the others said, ahead of the member's own turn.
    const relayed = `In the room so far:\n--- Ada\n${text}\n\nIt is your turn, Grace.`;
    expect(parseSubSessionPrompt(relayed)).toBeUndefined();
    expect(subSessionPromptApproves(relayed, { providerInstanceId: "zcode", task })).toBe(false);
    expect(parseSubSessionPrompt(`Look at the logs first.\n\n${text}`)).toBeUndefined();
    expect(parseSubSessionPrompt(`\n  ${text}\n`)).toEqual(parseSubSessionPrompt(text));
  });

  it("approves only the same task on the same agent", () => {
    expect(subSessionPromptApproves(text, { providerInstanceId: "zcode", task })).toBe(true);
    expect(subSessionPromptApproves(text, { providerInstanceId: "codex", task })).toBe(false);
    expect(
      subSessionPromptApproves(text, { providerInstanceId: "zcode", task: "Something else" }),
    ).toBe(false);
  });
});
