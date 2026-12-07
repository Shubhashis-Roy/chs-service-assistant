/**
 * Typed LLM failures. Callers switch on these to decide what the customer
 * sees: an "unavailable" error is worth a retry later, a quota error is not,
 * and invalid output means we must not use whatever came back.
 */

export class LlmError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = new.target.name;
  }
}

/** Transient: network, timeout, 5xx, or a per-minute rate limit. Retryable. */
export class LLMUnavailableError extends LlmError {}

/** Hard limit (usually the daily request quota). Retrying today will not help. */
export class LLMQuotaError extends LlmError {}

/** The model answered, but the answer was not usable (bad JSON, failed schema). */
export class LLMInvalidOutputError extends LlmError {}

/** Replay mode was asked for a recording that does not exist. */
export class RecordingMissingError extends LlmError {}

export interface ProviderFailure {
  kind: "unavailable" | "quota" | "other";
  status?: number;
  retryAfterMs?: number;
  message: string;
}

const DAILY_QUOTA_HINTS = [
  "perday",
  "per day",
  "requests per day",
  "daily limit",
  "generaterequestsperdaype",
];

// Gemini returns a RetryInfo hint in the error body, e.g. "retryDelay":"25s".
function parseRetryAfterMs(text: string): number | undefined {
  const retryDelay = /"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/i.exec(text);
  if (retryDelay?.[1]) return Number(retryDelay[1]) * 1000;

  const retryAfter = /retry-after"?\s*:\s*"?(\d+)/i.exec(text);
  if (retryAfter?.[1]) return Number(retryAfter[1]) * 1000;

  return undefined;
}

/**
 * Work out what a provider error means without depending on the SDK's error
 * class, so a different provider can be slotted in behind the same rules.
 * A 429 is the interesting case: the per-minute limit clears in seconds, the
 * daily one does not clear until midnight Pacific, so only one is retryable.
 */
export function classifyProviderError(error: unknown): ProviderFailure {
  const message = error instanceof Error ? error.message : String(error);
  const status =
    typeof error === "object" && error !== null && "status" in error
      ? Number((error as { status: unknown }).status)
      : undefined;
  const haystack = message.toLowerCase();

  if (status === 429 || haystack.includes("resource_exhausted")) {
    const isDaily = DAILY_QUOTA_HINTS.some((hint) => haystack.includes(hint));
    return {
      kind: isDaily ? "quota" : "unavailable",
      status: 429,
      retryAfterMs: parseRetryAfterMs(message),
      message,
    };
  }

  if (status !== undefined && status >= 500) {
    return { kind: "unavailable", status, retryAfterMs: parseRetryAfterMs(message), message };
  }

  // Network-level failures arrive without a status.
  if (
    status === undefined &&
    (error instanceof TypeError ||
      haystack.includes("fetch failed") ||
      haystack.includes("network") ||
      haystack.includes("econnreset") ||
      haystack.includes("etimedout") ||
      haystack.includes("socket hang up") ||
      haystack.includes("timed out") ||
      haystack.includes("aborted"))
  ) {
    return { kind: "unavailable", message };
  }

  return { kind: "other", status, message };
}
