import { createHash } from "node:crypto";

/**
 * A short, stable fingerprint of everything that changes what we ask a model
 * for: the prompt text, the schema, the tool declarations. It goes into the
 * run log and into the record/replay key, so an edited prompt can never be
 * answered by a recording made with the old wording.
 *
 * It lives in shared/ because Part A and Part B each own a prompt set and each
 * needs its own version. Deliberately not one version across both: a reviewer
 * who re-words a Part B triage prompt should not be forced to re-record every
 * Part A conversation.
 */
export function promptFingerprint(inputs: unknown): string {
  return createHash("sha256").update(JSON.stringify(inputs)).digest("hex").slice(0, 12);
}
