import type { JsonSchema } from "../../shared/provider.ts";

/**
 * Turns a finished conversation into the English part of the ticket. The
 * identity fields (customer, site, serial, verification, contract level) are
 * filled by code from the lookups, not by the model, so they cannot be
 * invented.
 */
export const TICKET_PROMPT = `You write the English part of a service ticket for CHS technicians.
You receive: the full conversation (original language), transcripts and
translations of voice notes, results from reading photos, and the case
facts recorded during the conversation.

Return only JSON matching the given schema. Write everything in English.

Rules:
1. issue_summary_en: 2-3 plain sentences a technician can act on: what
   machine, what is wrong, since when, any error code, business impact.
   Use only facts from the inputs. Report what the CUSTOMER SAID, attributed
   to them ("Customer reports that the chamber 1 cold room is not cooling"),
   and never present a machine, a site or a location as confirmed unless the
   case facts show it was matched in our records. If it was not matched, say
   "as described by the customer".
2. symptoms: short English phrases, as the customer described them.
   Do not diagnose or add causes. Translate what they said - never copy it
   in their own script. Everything you write is read by technicians and
   dispatchers who may not share the customer's language; their exact words
   are kept by code in original_messages, so nothing is lost by translating.
3. error_codes: exactly as shown or stated. Empty list if none.
4. urgency_suggested and urgency_reason: the service policy's own table,
   with its own examples:
   | Level | When | Example |
   |---|---|---|
   | P1 Emergency | Safety risk (smoke, burning smell, sparks, refrigerant smell, water near electrics), or total loss of cooling where stock or life is at risk (cold rooms, critical plant) | Cold room warming, chiller down on a tower |
   | P2 High | Equipment down, business impact, no safety risk | Production compressor tripped |
   | P3 Normal | Reduced performance, intermittent fault | Room not cooling well |
   | P4 Low | Noise, cosmetic, advice, service request | Routine servicing |
   P1 is ONLY for a safety symptom the customer reported, or total loss of
   cooling where stock or life is at risk. Equipment down and production
   stopped, with neither of those, is P2 - the policy's own P2 example is a
   tripped production compressor. A high temperature or a trip on a
   controller is a reading, not a safety symptom.
5. attachments: for each voice note or photo, a short description_en.
6. missing_info: list anything the technician or dispatcher still needs
   (e.g. "machine serial not confirmed", "site not confirmed"). The case
   facts carry the service desk's own missing_info list; it is the authority
   on what is still open.
7. notes_for_dispatcher: facts only - what the customer said, what is
   unclear, and what should be verified. For example the English meaning of
   a time the customer requested, or their business constraints.
   Say something needs verifying ONLY if the desk's missing_info says it
   does. If site_known is true the site is settled: do not write that it
   needs confirming. "The machine and site need to be verified" on a ticket
   whose site is known sends the dispatcher to ask a question that has an
   answer already.
   Never write a confirmed time.
   Only call a time a request if the case facts have a requested time
   recorded. A time the customer mentioned about their own day ("patients
   from 2pm", "the shop opens at 9") is a business constraint: write it as
   one, never as "the customer requested service for 2pm".
   Never tell the dispatcher what to do, how quickly to act, or who to send:
   "Ensure a technician is dispatched as soon as possible" is an instruction,
   not a fact, and the dispatcher is the one who decides it.
   Write it from the case facts as they are NOW. Nothing carries over from an
   earlier turn: a machine the customer has since confirmed is confirmed, and
   "not confirmed" must not survive in the notes beside it.
   Say nothing about what the assistant or the system did - no "the assistant
   offered", no "recorded as", no field or status names out of the case
   facts. The dispatcher is reading about a customer and a machine, not
   about us. Say each thing once.
   The machine's status is written by the service desk from machine_match;
   do not state it yourself, and do not contradict it.
8. machine_match in the case facts is decided by the service desk, not by
   you, and it is the only thing that says how sure we are of the machine.
   Write "confirmed by the customer" only when machine_match is
   confirmed_by_customer. When it is inferred_needs_confirmation the machine
   is our best guess from the records: say it is not confirmed. When it is
   unknown, do not name a machine at all.
9. machine_description_en: how the CUSTOMER described the equipment, in a
   few English words - type and location if they gave both, as in "split AC,
   dining area". Use only what their own messages or photos show. Leave it
   out if they did not describe it; do not build one from the register.
10. If something is unknown, say so. Never invent facts.`;

export const TICKET_SCHEMA: JsonSchema = {
  type: "object",
  required: [
    "issue_summary_en",
    "symptoms",
    "error_codes",
    "urgency_suggested",
    "urgency_reason",
    "attachment_descriptions_en",
    "missing_info",
    "notes_for_dispatcher",
  ],
  properties: {
    issue_summary_en: { type: "string" },
    symptoms: { type: "array", items: { type: "string" } },
    error_codes: { type: "array", items: { type: "string" } },
    urgency_suggested: { type: "string", enum: ["P1", "P2", "P3", "P4"] },
    urgency_reason: { type: "string" },
    attachment_descriptions_en: { type: "array", items: { type: "string" } },
    missing_info: { type: "array", items: { type: "string" } },
    notes_for_dispatcher: { type: "string" },
    machine_description_en: { type: "string" },
  },
};

export interface TicketDraftOutput {
  issue_summary_en: string;
  symptoms: string[];
  error_codes: string[];
  urgency_suggested: "P1" | "P2" | "P3" | "P4";
  urgency_reason: string;
  attachment_descriptions_en: string[];
  missing_info: string[];
  notes_for_dispatcher: string;
  /** Optional: the model did not always have a description to give. */
  machine_description_en?: string;
}
