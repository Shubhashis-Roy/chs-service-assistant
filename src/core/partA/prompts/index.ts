import { createHash } from "node:crypto";
import { CONFIRMATION_PROMPT, CONFIRMATION_SCHEMA } from "./confirmation.ts";
import { CONVERSATION_PROMPT, CONVERSATION_TOOLS } from "./conversation.ts";
import { TICKET_PROMPT, TICKET_SCHEMA } from "./ticket.ts";
import { TRANSCRIBE_PROMPT, TRANSCRIBE_SCHEMA } from "./transcribe.ts";
import { VISION_PROMPT, VISION_SCHEMA } from "./vision.ts";

export * from "./confirmation.ts";
export * from "./conversation.ts";
export * from "./render.ts";
export * from "./ticket.ts";
export * from "./transcribe.ts";
export * from "./vision.ts";

/** Everything that changes what we ask the model for. */
const FINGERPRINT_INPUTS = {
  transcribe: { prompt: TRANSCRIBE_PROMPT, schema: TRANSCRIBE_SCHEMA },
  vision: { prompt: VISION_PROMPT, schema: VISION_SCHEMA },
  conversation: { prompt: CONVERSATION_PROMPT, tools: CONVERSATION_TOOLS },
  ticket: { prompt: TICKET_PROMPT, schema: TICKET_SCHEMA },
  confirmation: { prompt: CONFIRMATION_PROMPT, schema: CONFIRMATION_SCHEMA },
};

export function promptFingerprint(inputs: unknown): string {
  return createHash("sha256").update(JSON.stringify(inputs)).digest("hex").slice(0, 12);
}

/**
 * Identifies this exact set of prompts and schemas. It goes into the run log
 * and into the record/replay key, so editing a prompt can never be answered
 * by a recording made with the old wording.
 */
export const PROMPT_VERSION = promptFingerprint(FINGERPRINT_INPUTS);
