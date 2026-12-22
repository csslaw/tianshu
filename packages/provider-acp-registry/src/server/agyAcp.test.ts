import { describe, expect, it } from "@effect/vitest";

import {
  agyLaunchArgs,
  agyRunsTurbo,
  classifyAgyPromptFailure,
  classifyAgyWarningMessage,
  isAgyRuntimeRestartError,
} from "./agyAcp.ts";

const policy = (runtimeMode: "full-access" | "auto" | "approval-required", extra = {}) => ({
  runtimeMode,
  interactionMode: "default" as const,
  cwd: null,
  ...extra,
});

describe("agy acp", () => {
  it("runs Turbo only in full access", () => {
    expect(agyRunsTurbo(policy("full-access"))).toBe(true);
    expect(agyRunsTurbo(policy("auto"))).toBe(false);
    expect(agyRunsTurbo(policy("approval-required"))).toBe(false);
    expect(agyRunsTurbo(policy("full-access", { maxRuntimeMode: "auto" }))).toBe(false);
    expect(agyRunsTurbo(policy("full-access", { approvalPolicy: "on-request" }))).toBe(false);
  });

  it("adds the Turbo flag once, and drops one a user wrote when the policy asks", () => {
    expect(agyLaunchArgs(["acp"], true)).toEqual(["acp", "--dangerously-skip-permissions"]);
    expect(agyLaunchArgs(["acp", "--dangerously-skip-permissions"], true)).toEqual([
      "acp",
      "--dangerously-skip-permissions",
    ]);
    expect(agyLaunchArgs(["acp", "--dangerously-skip-permissions"], false)).toEqual(["acp"]);
  });

  it("classifies agy harness warning replies and leaves ordinary text alone", () => {
    const m537 = classifyAgyWarningMessage(
      "\n⚠ failed to construct executor: unknown model key MODEL_PLACEHOLDER_M537: model not found\n",
    );
    expect(m537?.class).toBe("provider_error");
    expect(m537?.code).toBe("MODEL_NOT_FOUND");
    expect(m537?.retryable).toBe(true);

    const m669 = classifyAgyWarningMessage(
      "⚠ agent executor error: generating and executing: unknown model key MODEL_PLACEHOLDER_M669: model not found",
    );
    expect(m669?.code).toBe("MODEL_NOT_FOUND");

    const quota = classifyAgyWarningMessage(
      "⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 2h50m39s.",
    );
    expect(quota?.class).toBe("usage_limit");
    expect(quota?.code).toBe("QUOTA_EXHAUSTED");

    const invalid = classifyAgyWarningMessage(
      "⚠ INVALID_ARGUMENT (code 400): Request contains an invalid argument.",
    );
    expect(invalid?.class).toBe("provider_error");
    expect(invalid?.code).toBe("INVALID_ARGUMENT");
    expect(invalid?.retryable).toBe(false);

    const verification = classifyAgyWarningMessage("⚠ Verification Required");
    expect(verification?.class).toBe("permission_error");
    expect(verification?.code).toBe("VERIFICATION_REQUIRED");
    expect(verification?.retryable).toBe(false);

    expect(classifyAgyWarningMessage("⚠ 注意：明天 10 点开会")).toBeUndefined();
    expect(classifyAgyWarningMessage("普通回复内容")).toBeUndefined();
  });

  it("classifies stripped bridge errors and marks degraded errors for restart", () => {
    const failure = classifyAgyPromptFailure(
      new Error(
        "Antigravity failed to load available models from Google (network or proxy timeout); check proxy and retry.",
      ),
    );
    expect(failure?.class).toBe("transport_error");
    expect(failure?.code).toBe("NETWORK_ERROR");
    expect(failure?.retryable).toBe(true);

    expect(isAgyRuntimeRestartError(new Error("unknown model key MODEL_PLACEHOLDER_M537"))).toBe(
      true,
    );
    expect(isAgyRuntimeRestartError(new Error("failed to load available models"))).toBe(true);
    expect(isAgyRuntimeRestartError(new Error("TLS handshake timeout"))).toBe(true);
    expect(isAgyRuntimeRestartError(new Error("INVALID_ARGUMENT (code 400)"))).toBe(false);
  });
});
