import { isRuntimeModeAbove, type OrchestrationV2ProviderFailure } from "@t3tools/contracts";
import { makeProviderFailure } from "@t3tools/provider-core/server/failure";
import type { ProviderAdapterV2RuntimePolicy } from "@t3tools/provider-core/server/ProviderAdapter";

/**
 * Full access is the CLI's `always-proceed` (the App's Turbo preset). ACP offers no option for it,
 * only the launch flag, so the agent is started with it.
 */
export function agyRunsTurbo(policy: ProviderAdapterV2RuntimePolicy): boolean {
  const mode =
    policy.maxRuntimeMode !== undefined &&
    isRuntimeModeAbove(policy.runtimeMode, policy.maxRuntimeMode)
      ? policy.maxRuntimeMode
      : policy.runtimeMode;
  return (
    mode === "full-access" &&
    (policy.approvalPolicy === undefined || policy.approvalPolicy === "never")
  );
}

const AGY_TURBO_FLAG = "--dangerously-skip-permissions";

/** The launch arguments for the policy: the Turbo flag in full access, never otherwise. */
export function agyLaunchArgs(args: ReadonlyArray<string>, turbo: boolean): ReadonlyArray<string> {
  const rest = args.filter((arg) => arg !== AGY_TURBO_FLAG);
  return turbo ? [...rest, AGY_TURBO_FLAG] : rest;
}

const AGY_QUOTA_ERROR = /\b(?:Individual|Third-party) quota reached\b/i;
const AGY_EXECUTOR_MODEL_ERROR =
  /\b(?:failed to construct executor:|agent executor error:|unknown model key MODEL_PLACEHOLDER_)/i;
const AGY_NETWORK_ERROR =
  /\b(?:There was a network issue connecting to the server|failed to load available models|did not return available models|TLS handshake timeout)\b/i;
const AGY_VERIFICATION_ERROR = /\bVerification Required\b/i;
const AGY_STATUS_ERROR = /^([A-Z][A-Z0-9_]+) \(code (\d{3})\): (.+)$/s;

function classifyAgyErrorBody(body: string): OrchestrationV2ProviderFailure | undefined {
  const trimmed = body.trim();
  if (trimmed.length === 0) return undefined;
  if (AGY_QUOTA_ERROR.test(trimmed)) {
    return makeProviderFailure({
      class: "usage_limit",
      message: trimmed,
      code: "QUOTA_EXHAUSTED",
      retryable: true,
    });
  }
  if (AGY_EXECUTOR_MODEL_ERROR.test(trimmed)) {
    return makeProviderFailure({
      class: "provider_error",
      message: trimmed,
      code: "MODEL_NOT_FOUND",
      retryable: true,
    });
  }
  if (AGY_NETWORK_ERROR.test(trimmed)) {
    return makeProviderFailure({
      class: "transport_error",
      message: trimmed,
      code: "NETWORK_ERROR",
      retryable: true,
    });
  }
  if (AGY_VERIFICATION_ERROR.test(trimmed)) {
    return makeProviderFailure({
      class: "permission_error",
      message: trimmed,
      code: "VERIFICATION_REQUIRED",
      retryable: false,
    });
  }
  const statusMatch = AGY_STATUS_ERROR.exec(trimmed);
  if (statusMatch !== null) {
    const [, status, httpStatus, message] = statusMatch;
    const isRateLimited = httpStatus === "429" || status === "RESOURCE_EXHAUSTED";
    return makeProviderFailure({
      class: isRateLimited ? "usage_limit" : "provider_error",
      message: message!.trim(),
      code: status!,
      retryable: isRateLimited || Number(httpStatus) >= 500,
    });
  }
  return undefined;
}

/** Match only agy harness error replies prefixed with `⚠`, leaving normal text alone. */
export function classifyAgyWarningMessage(
  text: string,
): OrchestrationV2ProviderFailure | undefined {
  const trimmed = text.trim();
  if (!trimmed.startsWith("⚠")) return undefined;
  return classifyAgyErrorBody(trimmed.replace(/^⚠+\s*/, ""));
}

export function classifyAgyPromptFailure(
  cause: unknown,
): OrchestrationV2ProviderFailure | undefined {
  const message =
    cause instanceof Error
      ? cause.message
      : typeof cause === "object" &&
          cause !== null &&
          "message" in cause &&
          typeof cause.message === "string"
        ? cause.message
        : String(cause);
  return classifyAgyErrorBody(message);
}

export function isAgyRuntimeRestartError(cause: unknown): boolean {
  const message =
    cause instanceof Error
      ? cause.message
      : typeof cause === "object" &&
          cause !== null &&
          "message" in cause &&
          typeof cause.message === "string"
        ? cause.message
        : String(cause);
  return /\b(?:unknown model key|failed to construct executor|failed to load available models|did not return available models|TLS handshake timeout|network issue connecting to the server)\b/i.test(
    message,
  );
}
