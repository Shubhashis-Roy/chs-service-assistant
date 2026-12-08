import { promptFingerprint } from "../../shared/promptVersion.ts";
import { SUMMARY_SCHEMA, TRIAGE_BATCH_SCHEMA, TRIAGE_SYSTEM, triagePrompt, summaryPrompt } from "./triage.ts";

export * from "./triage.ts";

/** Everything that changes what we ask the model for in Part B. */
const FINGERPRINT_INPUTS = {
  system: TRIAGE_SYSTEM,
  triage: { prompt: triagePrompt([]), schema: TRIAGE_BATCH_SCHEMA },
  summary: { prompt: summaryPrompt({}), schema: SUMMARY_SCHEMA },
};

/**
 * Identifies this exact Part B prompt set. It goes into the run log and into
 * the record/replay key, so editing the triage prompt can never be answered by
 * a recording made with the old wording. Part A keeps its own version: a
 * reviewer who re-words a work order should not have to re-record every
 * WhatsApp conversation.
 */
export const PROMPT_VERSION = promptFingerprint(FINGERPRINT_INPUTS);
