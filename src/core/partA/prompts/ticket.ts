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
   Do not diagnose or add causes.
3. error_codes: exactly as shown or stated. Empty list if none.
4. urgency_suggested and urgency_reason: use P1-P4 as defined:
   P1 = safety risk, or total loss of cooling where stock or life is at risk;
   P2 = equipment down with business impact, no safety risk;
   P3 = reduced performance or intermittent fault;
   P4 = noise, cosmetic, advice, routine service.
5. attachments: for each voice note or photo, a short description_en.
6. missing_info: list anything the technician or dispatcher still needs
   (e.g. "machine serial not confirmed", "site not confirmed").
7. notes_for_dispatcher: facts only - what the customer said, what is
   unclear, and what should be verified. For example the English meaning of
   a time the customer requested, or their business constraints.
   Never write a confirmed time.
   Only call a time a request if the case facts have a requested time
   recorded. A time the customer mentioned about their own day ("patients
   from 2pm", "the shop opens at 9") is a business constraint: write it as
   one, never as "the customer requested service for 2pm".
   Never tell the dispatcher what to do, how quickly to act, or who to send:
   "Ensure a technician is dispatched as soon as possible" is an instruction,
   not a fact, and the dispatcher is the one who decides it.
8. If something is unknown, say so. Never invent facts.`;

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
}
