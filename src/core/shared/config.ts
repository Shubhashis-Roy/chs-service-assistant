import path from "node:path";

export type LlmMode = "live" | "record" | "replay";

/** Each LLM call names its step, so a single step can be moved to a stronger model. */
export type LlmStep = "transcribe" | "vision" | "chat" | "ticket" | "triage";

export const LLM_STEPS: LlmStep[] = ["transcribe", "vision", "chat", "ticket", "triage"];

export interface Config {
  llmMode: LlmMode;
  geminiApiKey: string;
  geminiModel: string;
  /** Tried once when a step fails as unavailable or out of quota. "" means none. */
  geminiFallbackModel: string;
  /** Model per step, already resolved against GEMINI_MODEL. */
  models: Record<LlmStep, string>;
  timeoutMs: number;
  maxRetries: number;
  /** Client-side cap, kept under the provider's requests-per-minute limit. */
  maxRequestsPerMinute: number;
  /**
   * ISO 8601 instant that replaces "now" everywhere (desk hours, timestamps).
   * The current Dubai time is inside the conversation system prompt, so it is
   * part of the recording key: without a frozen clock no recording would ever
   * replay. "" means use the real clock.
   */
  nowOverride: string;
  paths: {
    sampleData: string;
    data: string;
    logs: string;
    recordings: string;
  };
}

type Env = Record<string, string | undefined>;

const LLM_MODES: LlmMode[] = ["live", "record", "replay"];
const DEFAULT_MODEL = "gemini-3.5-flash-lite";
const DEFAULT_TIMEOUT_MS = 60_000;
const DEFAULT_MAX_RETRIES = 3;
const DEFAULT_RPM = 14; // the free tier allows 15/min; leave a little headroom

const STEP_ENV_VARS: Record<LlmStep, string> = {
  transcribe: "MODEL_TRANSCRIBE",
  vision: "MODEL_VISION",
  chat: "MODEL_CHAT",
  ticket: "MODEL_TICKET",
  triage: "MODEL_TRIAGE",
};

/**
 * From sample_data/partA/service_policy.md. Fictitious: the policy file states
 * this number is invented for the test. Only ever given out on a P1/safety
 * case, and passed into the prompt as a placeholder rather than written into
 * the prompt text.
 */
export const EMERGENCY_LINE = "+971 4 000 0000";

export class ConfigError extends Error {
  constructor(problems: string[]) {
    super(
      `Invalid environment:\n  - ${problems.join("\n  - ")}\n` +
        `Copy .env.example to .env and fill it in.`,
    );
    this.name = "ConfigError";
  }
}

function readPositiveInt(
  env: Env,
  name: string,
  fallback: number,
  problems: string[],
): number {
  const raw = env[name]?.trim();
  if (!raw) return fallback;

  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) {
    problems.push(`${name} must be a positive number, got "${raw}"`);
    return fallback;
  }
  return value;
}

// Everything is resolved against the repo root so that the Next.js app, the
// Part B script and the tests all read and write the same folders.
function buildConfig(env: Env, rootDir: string): Config {
  const problems: string[] = [];

  const llmMode = (env.LLM_MODE?.trim() || "live") as LlmMode;
  if (!LLM_MODES.includes(llmMode)) {
    problems.push(`LLM_MODE must be one of ${LLM_MODES.join(" | ")}, got "${env.LLM_MODE}"`);
  }

  const geminiApiKey = env.GEMINI_API_KEY?.trim() ?? "";
  // replay serves saved recordings, so a reviewer can run the project without a key.
  if (!geminiApiKey && llmMode !== "replay") {
    problems.push(`GEMINI_API_KEY is required when LLM_MODE is "${llmMode}"`);
  }

  const geminiModel = env.GEMINI_MODEL?.trim() || DEFAULT_MODEL;
  const models = Object.fromEntries(
    LLM_STEPS.map((step) => [step, env[STEP_ENV_VARS[step]]?.trim() || geminiModel]),
  ) as Record<LlmStep, string>;

  const timeoutMs = readPositiveInt(env, "LLM_TIMEOUT_MS", DEFAULT_TIMEOUT_MS, problems);
  const maxRetries = readPositiveInt(env, "LLM_MAX_RETRIES", DEFAULT_MAX_RETRIES, problems);
  const maxRequestsPerMinute = readPositiveInt(env, "LLM_MAX_RPM", DEFAULT_RPM, problems);

  const nowOverride = env.CHS_NOW?.trim() ?? "";
  if (nowOverride && Number.isNaN(Date.parse(nowOverride))) {
    problems.push(`CHS_NOW must be an ISO 8601 date-time, got "${nowOverride}"`);
  }

  if (problems.length > 0) throw new ConfigError(problems);

  return {
    llmMode,
    geminiApiKey,
    geminiModel,
    geminiFallbackModel: env.GEMINI_FALLBACK_MODEL?.trim() || "",
    models,
    timeoutMs,
    maxRetries,
    maxRequestsPerMinute,
    nowOverride,
    paths: {
      sampleData: path.join(rootDir, "sample_data"),
      data: path.join(rootDir, "data"),
      logs: path.join(rootDir, "logs"),
      recordings: path.join(rootDir, "recordings"),
    },
  };
}

let cached: Config | null = null;

/**
 * Read and validate the environment. Lazy and cached so that a script can call
 * `import "dotenv/config"` before the first use, and so tests can reset it.
 */
export function getConfig(): Config {
  cached ??= buildConfig(process.env, process.cwd());
  return cached;
}

export function resetConfigForTests(): void {
  cached = null;
}

export const __testing = { buildConfig };
