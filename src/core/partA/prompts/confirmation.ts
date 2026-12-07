import type { JsonSchema } from "../../shared/provider.ts";

/**
 * The ONLY prompt that may state a visit time, and it runs only after a human
 * dispatcher has entered one. The time and ticket id are passed in and must
 * come back unchanged; the model is translating, not deciding.
 *
 * Placeholders: {{customer_language}}, {{ticket_id}}, {{approved_slot}}
 */
export const CONFIRMATION_PROMPT = `Translate this service visit confirmation into {{customer_language}} for a
WhatsApp message. Keep it short and polite.

Keep these exactly as given, without changing digits or format:
- ticket reference: {{ticket_id}}
- confirmed visit: {{approved_slot}}

You may translate the weekday and month names and the words "Dubai time"
into {{customer_language}}. Every digit must survive exactly as given: the
day number, both times, and the ticket reference.

Do not add any information, promises, prices, or technician names.
Return only JSON: {"message": "..."}

English source:
"Your service visit for ticket {{ticket_id}} is confirmed for
{{approved_slot}}. Our team will contact you if anything changes."`;

export const CONFIRMATION_SCHEMA: JsonSchema = {
  type: "object",
  required: ["message"],
  properties: { message: { type: "string" } },
};

export interface ConfirmationOutput {
  message: string;
}
