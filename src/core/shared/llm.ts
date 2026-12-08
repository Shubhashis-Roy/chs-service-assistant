import path from "node:path";
import Ajv2020 from "ajv/dist/2020.js";
import type { ValidateFunction } from "ajv";
import { getConfig, type Config, type LlmStep } from "./config.ts";
import {
  classifyProviderError,
  LLMInvalidOutputError,
  LLMQuotaError,
  LLMUnavailableError,
} from "./errors.ts";
import { createGeminiProvider } from "./gemini.ts";
import { createRunLogger, type RunLogger } from "./logger.ts";
import { createRateLimiter, type RateLimiter } from "./rate-limit.ts";
import { createRecordingStore, type RecordingStore } from "./replay.ts";
import type {
  ChatTurn,
  JsonSchema,
  LlmFile,
  LlmProvider,
  ProviderRequest,
  ProviderResult,
  ToolCall,
  ToolDeclaration,
} from "./provider.ts";

export type {
  ChatTurn,
  JsonSchema,
  LlmFile,
  LlmProvider,
  ToolCall,
  ToolDeclaration,
  ToolResult,
} from "./provider.ts";
export { LLMInvalidOutputError, LLMQuotaError, LLMUnavailableError } from "./errors.ts";

const ajv = new Ajv2020({ allErrors: true, strict: false });
const validators = new Map<string, ValidateFunction>();

function validatorFor(schema: JsonSchema): ValidateFunction {
  const key = JSON.stringify(schema);
  let validate = validators.get(key);
  if (!validate) {
    validate = ajv.compile(schema);
    validators.set(key, validate);
  }
  return validate;
}

const AUDIO_MIME_BY_EXTENSION: Record<string, string> = {
  ".ogg": "audio/ogg",
  ".oga": "audio/ogg",
  ".opus": "audio/ogg",
  ".mp3": "audio/mpeg",
  ".m4a": "audio/mp4",
  ".mp4": "audio/mp4",
  ".aac": "audio/aac",
  ".wav": "audio/wav",
  ".flac": "audio/flac",
  ".aiff": "audio/aiff",
};

const IMAGE_MIME_BY_EXTENSION: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".heic": "image/heic",
  ".heif": "image/heif",
};

/** WhatsApp voice notes arrive as Ogg/Opus; the rest are what customers forward. */
export function audioMimeType(fileName: string): string {
  const mime = AUDIO_MIME_BY_EXTENSION[path.extname(fileName).toLowerCase()];
  if (!mime) throw new Error(`Unsupported audio file type: ${fileName}`);
  return mime;
}

export function imageMimeType(fileName: string): string {
  const mime = IMAGE_MIME_BY_EXTENSION[path.extname(fileName).toLowerCase()];
  if (!mime) throw new Error(`Unsupported image file type: ${fileName}`);
  return mime;
}

export interface TranscriptResult {
  /** What was said, in the original language. Empty when nothing was audible. */
  transcript: string;
  /** ISO 639-1 code, or "und" when it could not be told. */
  language: string;
  /** false when the audio is too unclear to act on — a graded failure case. */
  audible: boolean;
  note: string;
}

const TRANSCRIPT_SCHEMA: JsonSchema = {
  type: "object",
  properties: {
    transcript: { type: "string" },
    language: { type: "string" },
    audible: { type: "boolean" },
    note: { type: "string" },
  },
  required: ["transcript", "language", "audible", "note"],
  additionalProperties: false,
};

const TRANSCRIBE_INSTRUCTION =
  "Transcribe this audio exactly as spoken, in its own language and script. " +
  "Do not translate, summarise or guess at words you cannot hear. " +
  "Set audible to false if the recording is too unclear to transcribe, and " +
  'set language to the ISO 639-1 code of the language spoken, or "und" if unclear.';

export interface LlmClientOptions {
  config: Config;
  /** Default prompt version for every call; a call may override it. */
  promptVersion?: string;
  provider?: LlmProvider;
  logger?: RunLogger;
  rateLimiter?: RateLimiter;
  store?: RecordingStore;
  sleep?: (ms: number) => Promise<void>;
}

export interface CallOptions {
  step: LlmStep;
  promptVersion?: string;
  prompt?: string;
  system?: string;
  files?: LlmFile[];
  turns?: ChatTurn[];
}

export interface ChatResult {
  text: string | null;
  toolCalls: ToolCall[];
  /** Carried back into the conversation history; see ToolCall.thoughtSignature. */
  textThoughtSignature?: string;
}

export interface LlmClient {
  generateText: (options: CallOptions) => Promise<string>;
  generateStructured: <T>(options: CallOptions & { schema: JsonSchema }) => Promise<T>;
  transcribeAudio: (file: LlmFile, instruction?: string) => Promise<TranscriptResult>;
  analyzeImage: <T>(file: LlmFile, schema: JsonSchema, prompt: string) => Promise<T>;
  chatWithTools: (
    options: CallOptions & { turns: ChatTurn[]; tools: ToolDeclaration[] },
  ) => Promise<ChatResult>;
  logger: RunLogger;
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export function createLlmClient(options: LlmClientOptions): LlmClient {
  const { config } = options;
  const logger = options.logger ?? createRunLogger(config.paths.logs);
  const limiter =
    options.rateLimiter ?? createRateLimiter({ maxPerMinute: config.maxRequestsPerMinute });
  const store = options.store ?? createRecordingStore(config.paths.recordings);
  const sleep = options.sleep ?? defaultSleep;
  const clientPromptVersion = options.promptVersion;

  // Built on first use so that replay mode never needs an API key.
  let provider: LlmProvider | null = options.provider ?? null;
  function getProvider(): LlmProvider {
    provider ??= createGeminiProvider(config.geminiApiKey);
    return provider;
  }

  function turnsFor(options: CallOptions): ChatTurn[] {
    if (options.turns) return options.turns;
    return [{ role: "user", text: options.prompt ?? "", files: options.files }];
  }

  /** One attempt: rate limit, call, classify anything that comes back. */
  async function attempt(request: ProviderRequest): Promise<ProviderResult> {
    await limiter.acquire();
    try {
      return await getProvider().generate(request);
    } catch (error) {
      const failure = classifyProviderError(error);
      if (failure.kind === "quota") {
        throw new LLMQuotaError(`Gemini quota exhausted: ${failure.message}`, { cause: error });
      }
      if (failure.kind === "unavailable") {
        const unavailable = new LLMUnavailableError(
          `Gemini unavailable: ${failure.message}`,
          { cause: error },
        );
        Object.assign(unavailable, { retryAfterMs: failure.retryAfterMs });
        throw unavailable;
      }
      throw error;
    }
  }

  /**
   * Retry only what retrying can fix. A per-minute 429 and a 5xx clear on their
   * own; the daily quota does not clear until midnight Pacific, so failing fast
   * there is kinder than burning the remaining budget.
   */
  async function callWithRetries(
    request: ProviderRequest,
    maxRetries: number = config.maxRetries,
  ): Promise<{ result: ProviderResult; retries: number }> {
    let retries = 0;
    let lastError: unknown;

    for (let attemptNo = 0; attemptNo <= maxRetries; attemptNo += 1) {
      try {
        return { result: await attempt(request), retries };
      } catch (error) {
        lastError = error;
        if (!(error instanceof LLMUnavailableError) || attemptNo === maxRetries) break;

        const hinted = (error as { retryAfterMs?: number }).retryAfterMs;
        const backoff = hinted ?? Math.min(30_000, 500 * 2 ** attemptNo);
        retries += 1;
        logger.log("llm_retry", {
          step: request.step,
          model: request.model,
          attempt: attemptNo + 1,
          waitMs: backoff,
          reason: error.message,
        });
        await sleep(backoff);
      }
    }

    throw lastError;
  }

  /** Record/replay sits outside the retry loop: a recording is already an answer. */
  async function run(
    request: ProviderRequest,
    maxRetries: number = config.maxRetries,
  ): Promise<ProviderResult> {
    const started = Date.now();
    const base = {
      step: request.step,
      model: request.model,
      mode: config.llmMode,
      promptVersion: request.promptVersion,
    };

    if (config.llmMode === "replay") {
      try {
        const result = store.require(request);
        logger.log("llm_call", { ...base, outcome: "replayed", durationMs: Date.now() - started });
        return result;
      } catch (error) {
        // A missing recording is a failed call and belongs in the run log too.
        logger.log("llm_call", {
          ...base,
          outcome: "error",
          durationMs: Date.now() - started,
          errorType: error instanceof Error ? error.name : "unknown",
          error: error instanceof Error ? error.message : String(error),
        });
        throw error;
      }
    }

    try {
      const { result, retries } = await callWithRetries(request, maxRetries);
      if (config.llmMode === "record") store.save(request, result);
      logger.log("llm_call", {
        ...base,
        outcome: "ok",
        durationMs: Date.now() - started,
        retries,
        usage: result.usage,
        toolCalls: result.toolCalls.map((call) => call.name),
      });
      return result;
    } catch (error) {
      logger.log("llm_call", {
        ...base,
        outcome: "error",
        durationMs: Date.now() - started,
        errorType: error instanceof Error ? error.name : "unknown",
        error: error instanceof Error ? error.message : String(error),
      });
      throw error;
    }
  }

  /**
   * Try the step's model, then the fallback once. Only unavailable/quota
   * failures fall through: a malformed request would fail the same way twice.
   *
   * "Once" means one request, not another full retry loop. The fallback is
   * there to answer when the main model will not, and it is usually the
   * scarcer model - one triage run spent 18 requests on it against a 20-a-day
   * free tier, all of them 503s, because each of three failed batches retried
   * it six times. A model that is busy now was busy a second ago.
   */
  async function runWithFallback(
    request: Omit<ProviderRequest, "model">,
  ): Promise<ProviderResult> {
    const primary = config.models[request.step];
    try {
      return await run({ ...request, model: primary });
    } catch (error) {
      const retryable = error instanceof LLMUnavailableError || error instanceof LLMQuotaError;
      if (!retryable || !config.geminiFallbackModel || config.geminiFallbackModel === primary) {
        throw error;
      }
      logger.log("llm_fallback", {
        step: request.step,
        from: primary,
        to: config.geminiFallbackModel,
        reason: error.message,
      });
      return run({ ...request, model: config.geminiFallbackModel }, 0);
    }
  }

  function baseRequest(options: CallOptions): Omit<ProviderRequest, "model"> {
    return {
      step: options.step,
      promptVersion: options.promptVersion ?? clientPromptVersion,
      system: options.system,
      turns: turnsFor(options),
      timeoutMs: config.timeoutMs,
    };
  }

  function parseAndValidate<T>(text: string | null, schema: JsonSchema): T {
    if (!text?.trim()) throw new LLMInvalidOutputError("Model returned no text");

    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new LLMInvalidOutputError(`Model returned text that is not JSON: ${text.slice(0, 200)}`);
    }

    const validate = validatorFor(schema);
    if (!validate(parsed)) {
      throw new LLMInvalidOutputError(`JSON did not match the schema: ${ajv.errorsText(validate.errors)}`);
    }
    return parsed as T;
  }

  async function generateStructured<T>(options: CallOptions & { schema: JsonSchema }): Promise<T> {
    const request = { ...baseRequest(options), responseSchema: options.schema };
    const first = await runWithFallback(request);

    try {
      return parseAndValidate<T>(first.text, options.schema);
    } catch (error) {
      if (!(error instanceof LLMInvalidOutputError) || config.llmMode === "replay") throw error;

      // One correction attempt, telling the model exactly what was wrong with
      // its last answer. If it cannot fix it, we do not use the output at all.
      logger.log("llm_invalid_output", { step: options.step, error: error.message });
      const retried = await runWithFallback({
        ...request,
        turns: [
          ...request.turns,
          { role: "model", text: first.text ?? "" },
          {
            role: "user",
            text: `That response was rejected: ${error.message}. Reply with JSON matching the schema and nothing else.`,
          },
        ],
      });
      return parseAndValidate<T>(retried.text, options.schema);
    }
  }

  return {
    logger,

    async generateText(options) {
      const result = await runWithFallback(baseRequest(options));
      // A 200 with no text is a real failure mode, not an empty answer.
      if (!result.text?.trim()) throw new LLMInvalidOutputError("Model returned no text");
      return result.text;
    },

    generateStructured,

    transcribeAudio(file, instruction = TRANSCRIBE_INSTRUCTION) {
      return generateStructured<TranscriptResult>({
        step: "transcribe",
        prompt: instruction,
        files: [file],
        schema: TRANSCRIPT_SCHEMA,
      });
    },

    analyzeImage(file, schema, prompt) {
      return generateStructured({ step: "vision", prompt, files: [file], schema });
    },

    async chatWithTools(options) {
      const result = await runWithFallback({
        ...baseRequest(options),
        tools: options.tools,
      });
      return {
        text: result.text,
        toolCalls: result.toolCalls,
        ...(result.textThoughtSignature
          ? { textThoughtSignature: result.textThoughtSignature }
          : {}),
      };
    },
  };
}

let shared: LlmClient | null = null;

/** The app-wide client. Tests build their own with createLlmClient instead. */
export function getLlmClient(): LlmClient {
  shared ??= createLlmClient({ config: getConfig() });
  return shared;
}

export function resetLlmClientForTests(): void {
  shared = null;
}
