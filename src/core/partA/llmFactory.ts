import path from "node:path";
import { getConfig } from "../shared/config.ts";
import { createLlmClient, type LlmClient } from "../shared/llm.ts";
import { createRunLogger, type RunLogger } from "../shared/logger.ts";
import { createRateLimiter, type RateLimiter } from "../shared/rate-limit.ts";
import { createRecordingStore, type RecordingStore } from "../shared/replay.ts";
import { PROMPT_VERSION } from "./prompts/index.ts";

/**
 * Each conversation gets its own run log - a reviewer opens one file and sees
 * that whole case - but the rate limiter and the recording store are shared
 * across every case in the process. A limiter per case would let ten
 * conversations fire ten requests a second between them and still believe
 * each was under the cap.
 */

let limiter: RateLimiter | null = null;
let store: RecordingStore | null = null;

export interface CaseLlm {
  client: LlmClient;
  logger: RunLogger;
}

/** Where this case's run log is, so a reviewer can be pointed straight at it. */
export function caseLogFile(caseId: string): string {
  return path.join(getConfig().paths.logs, `${caseId}.jsonl`);
}

export function createCaseLlm(caseId: string): CaseLlm {
  const config = getConfig();
  limiter ??= createRateLimiter({ maxPerMinute: config.maxRequestsPerMinute });
  store ??= createRecordingStore(config.paths.recordings);

  // The run id is the case id, so later messages append to the same log file.
  const logger = createRunLogger(config.paths.logs, caseId);

  const client = createLlmClient({
    config,
    // Goes into the run log and the recording key: an edited prompt can never
    // be answered by a recording made with the old wording.
    promptVersion: PROMPT_VERSION,
    logger,
    rateLimiter: limiter,
    store,
  });

  return { client, logger };
}

export function resetLlmFactoryForTests(): void {
  limiter = null;
  store = null;
}
