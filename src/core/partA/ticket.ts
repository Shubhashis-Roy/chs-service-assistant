import fs from "node:fs";
import path from "node:path";
import Ajv2020 from "ajv/dist/2020.js";
import type { SchemaObject, ValidateFunction } from "ajv";
import { getConfig, type Config } from "../shared/config.ts";
import type { RunLogger } from "../shared/logger.ts";
import type { LlmClient } from "../shared/llm.ts";
import type { CaseState, MachineMatch, Urgency } from "./caseState.ts";
import { TICKET_PROMPT, TICKET_SCHEMA, type TicketDraftOutput } from "./prompts/index.ts";
import type { Queue } from "./queue.ts";
import { normaliseSerial, type Repo } from "./repo.ts";

/**
 * Builds the ticket the technicians read.
 *
 * The split is the point of this file: the model writes only prose
 * (the summary, the symptom wording, the reason, the dispatcher note), and
 * code fills every field a wrong value would be dangerous in - who the
 * customer is, whether they are verified, which machine, the contract level,
 * what is still missing, and the status. The model cannot invent a customer
 * because it is never asked for one.
 */

export type TicketStatus = "pending_dispatcher_review" | "needs_info" | "escalated_to_human_now";

export interface TicketAttachment {
  type: "voice" | "image";
  file: string;
  description_en: string;
  transcript_original: string | null;
  transcript_en: string | null;
}

export interface Ticket {
  customer_id: string | null;
  customer_verified: boolean;
  contact_name: string | null;
  contact_phone: string;
  site_id: string | null;
  machine_serial: string | null;
  machine_match: MachineMatch;
  machine_type: string | null;
  issue_summary_en: string;
  symptoms: string[];
  error_codes: string[];
  urgency_suggested: Urgency;
  urgency_reason: string;
  safety_concern: boolean;
  customer_language: string;
  customer_requested_time: string | null;
  contract_level_on_record: string | null;
  attachments: TicketAttachment[];
  original_messages: string[];
  missing_info: string[];
  duplicate_of: string | null;
  status: TicketStatus;
  dispatcher_confirmation_required: true;
  notes_for_dispatcher: string;
}

const AI_UNAVAILABLE_SUMMARY =
  "Automatic summary unavailable; see original messages.";

let validator: ValidateFunction | null = null;

/**
 * Validated against the file we were given, not a copy of it: if the schema
 * changes under us, we want the build to fail rather than quietly diverge.
 */
function ticketValidator(config: Config): ValidateFunction {
  if (!validator) {
    const schemaPath = path.join(config.paths.sampleData, "partA", "ticket_schema.json");
    const schema = JSON.parse(fs.readFileSync(schemaPath, "utf8")) as SchemaObject;
    validator = new Ajv2020({ allErrors: true, strict: false }).compile(schema);
  }
  return validator;
}

export function resetTicketValidatorForTests(): void {
  validator = null;
}

export interface TicketValidation {
  valid: boolean;
  errors: string;
}

export function validateTicket(ticket: Ticket, config: Config = getConfig()): TicketValidation {
  const validate = ticketValidator(config);
  const valid = validate(ticket);
  return {
    valid,
    errors: valid
      ? ""
      : (validate.errors ?? [])
          .map((error) => `${error.instancePath || "/"} ${error.message ?? ""}`)
          .join("; "),
  };
}

/**
 * Rule 6: a fixed checklist, computed from the case rather than asked of the
 * model, so "what is still missing" means the same thing on every ticket.
 */
export function computeMissingInfo(state: CaseState): string[] {
  const missing: string[] = [];
  const { facts } = state;

  if (!state.verified) {
    if (!facts.contactName) missing.push("contact name not provided");
    if (!facts.companyStated) missing.push("company not confirmed");
  }
  if (!facts.siteId && !facts.siteStated) missing.push("site not confirmed");

  if (facts.machineMatch === "unknown" || !facts.serial) {
    if (!facts.machineDescription) missing.push("machine not identified");
    else missing.push("machine serial not provided");
  } else if (facts.machineMatch === "inferred_needs_confirmation") {
    missing.push("machine serial not confirmed");
  }

  if (facts.symptoms.length === 0) missing.push("symptom description missing");
  if (!facts.urgencySuggested && !facts.businessImpact) {
    missing.push("business impact / urgency not confirmed");
  }

  return missing;
}

export function computeStatus(state: CaseState, missingInfo: string[]): TicketStatus {
  if (state.facts.safetyConcern) return "escalated_to_human_now";
  return missingInfo.length > 0 ? "needs_info" : "pending_dispatcher_review";
}

/**
 * A duplicate is the same customer AND the same machine. The same customer
 * with a different serial is a second fault, not a repeat - merging those
 * would hide a real job.
 */
export function findDuplicate(
  state: CaseState,
  repo: Repo,
  queue: Queue,
): string | null {
  if (!state.customerId || !state.facts.serial) return null;
  const serial = normaliseSerial(state.facts.serial).replace(/-/g, "");

  const sameSerial = (candidate: string | null): boolean =>
    candidate !== null && normaliseSerial(candidate).replace(/-/g, "") === serial;

  // Every entry in open_tickets.json is open; its status text is free prose.
  for (const open of repo.openTickets()) {
    if (open.customer_id === state.customerId && sameSerial(open.machine_serial)) {
      return open.ticket_id;
    }
  }

  for (const envelope of queue.list()) {
    if (envelope.case_id === state.caseId) continue;
    if (envelope.dispatcher_state === "rejected") continue;
    if (
      envelope.ticket.customer_id === state.customerId &&
      sameSerial(envelope.ticket.machine_serial)
    ) {
      return envelope.ticket_id;
    }
  }

  return null;
}

/**
 * The kinds of equipment a customer can describe in words, and the words the
 * register uses for the same thing. Deliberately a small keyword table rather
 * than anything clever: it only has to answer "is this obviously not one of
 * the machines we have on file for them", and a wrong guess here costs the
 * dispatcher one extra question on a call they are making anyway.
 */
const EQUIPMENT_KINDS: { kind: string; words: string[] }[] = [
  { kind: "cold room", words: ["cold room", "coldroom", "cold-room", "cold store", "chiller room", "freezer room", "walk-in"] },
  { kind: "freezer", words: ["freezer", "deep freeze"] },
  { kind: "chiller", words: ["chiller"] },
  { kind: "air conditioning unit", words: ["air conditioner", "air-conditioner", "air conditioning", "ac unit", "split ac", "split unit", "packaged ac", "vrf", "fcu", "ahu", "air handling"] },
  { kind: "air compressor", words: ["compressor", "compressed air", "air dryer"] },
  { kind: "ice machine", words: ["ice machine", "ice maker"] },
];

function kindOf(text: string): { kind: string; words: string[] } | null {
  const haystack = text.toLowerCase();
  for (const entry of EQUIPMENT_KINDS) {
    if (entry.words.some((word) => haystack.includes(word))) return entry;
  }
  return null;
}

/**
 * The customer describes equipment we have no record of them owning.
 *
 * This is a dispatcher-only note, never a reply: telling a customer "you do
 * not have a cold room" would be both rude and wrong when the register is
 * simply out of date. But a summary that states "the cold room at <their
 * site>" as fact, when nothing on file matches, is how a technician ends up
 * at the wrong place with the wrong parts.
 */
export function describedEquipmentMismatch(state: CaseState, repo: Repo): string | null {
  if (!state.verified || !state.customerId) return null;
  // Once a real machine is matched there is nothing to doubt.
  if (state.facts.serial && state.facts.machineMatch !== "unknown") return null;

  const described = kindOf(state.facts.machineDescription ?? "");
  if (!described) return null;

  const theirs = repo.listMachinesForCustomer(state.customerId);
  const matches = theirs.some((machine) => {
    const type = machine.type.toLowerCase().replace(/-/g, " ");
    return described.words.some((word) => type.includes(word.replace(/-/g, " ")));
  });
  if (matches) return null;

  return `Customer describes ${described.kind}; no matching machine on record for this customer. Confirm on call-back.`;
}

function contractLevelFor(state: CaseState, repo: Repo): string | null {
  // Rule 4, with one extra guard: a serial we have not tied to this customer
  // may belong to someone else, and their contract level is not ours to copy.
  if (!state.facts.serial || !state.customerId) return null;
  const machine = repo.findMachineBySerial(state.facts.serial);
  if (!machine || !repo.machineBelongsToCustomer(machine, state.customerId)) return null;
  return machine.contract_id;
}

function dispatcherNotes(state: CaseState, extra: string[]): string {
  const lines = [...extra];

  if (state.knownButNotAuthorised) {
    lines.push(
      "This number is on file but the contact is not marked authorised. Treated as unverified; confirm identity before booking.",
    );
  }
  if (!state.verified) {
    lines.push("Sender not verified. Policy: call back to confirm identity before booking.");
  }
  if (state.facts.requestedTimeVerbatim) {
    // Rule 10: their words go on the ticket whether or not the model wrote a
    // note about them, because this is the fact a dispatcher acts on.
    const english = state.facts.requestedTimeEn ? ` (${state.facts.requestedTimeEn})` : "";
    lines.push(
      `Customer asked for "${state.facts.requestedTimeVerbatim}"${english} - requested, not agreed.`,
    );
  }
  if (state.aiUnavailable) {
    lines.push("AI unavailable during this conversation; parts of this ticket were not summarised.");
  }
  lines.push(...state.notes);

  return lines.filter(Boolean).join(" ");
}

function attachmentsFor(state: CaseState, descriptions: string[]): TicketAttachment[] {
  return state.attachments.map((attachment, index) => ({
    type: attachment.type,
    // The model's description is better prose; ours is the honest fallback.
    description_en: descriptions[index]?.trim() || attachment.description_en,
    file: attachment.file,
    transcript_original: attachment.transcript_original,
    transcript_en: attachment.transcript_en,
  }));
}

export interface BuildTicketDeps {
  repo: Repo;
  queue: Queue;
  config?: Config;
  logger: RunLogger;
}

interface AssembleInput {
  state: CaseState;
  deps: BuildTicketDeps;
  summary: string;
  symptoms: string[];
  errorCodes: string[];
  urgency: Urgency;
  urgencyReason: string;
  attachmentDescriptions: string[];
  aiNotes: string[];
}

function assemble(input: AssembleInput): Ticket {
  const { state, deps } = input;
  const missingInfo = computeMissingInfo(state);
  const duplicateOf = findDuplicate(state, deps.repo, deps.queue);

  const notes = [...input.aiNotes];
  if (duplicateOf) {
    notes.push(`Possible duplicate of ${duplicateOf} (same customer and machine).`);
  }
  const mismatch = describedEquipmentMismatch(state, deps.repo);
  if (mismatch) notes.push(mismatch);

  return {
    customer_id: state.customerId,
    customer_verified: state.verified,
    contact_name: state.contactNameOnRecord ?? state.facts.contactName,
    contact_phone: state.senderPhone,
    site_id: state.facts.siteId,
    machine_serial: state.facts.serial,
    machine_match: state.facts.machineMatch,
    machine_type: state.facts.machineType,
    issue_summary_en: input.summary,
    symptoms: input.symptoms,
    error_codes: input.errorCodes,
    // Rule 7: safety overrides whatever the model suggested.
    urgency_suggested: state.facts.safetyConcern ? "P1" : input.urgency,
    urgency_reason: input.urgencyReason,
    safety_concern: state.facts.safetyConcern,
    customer_language: state.replyLanguage,
    customer_requested_time: state.facts.requestedTimeVerbatim,
    contract_level_on_record: contractLevelFor(state, deps.repo),
    attachments: attachmentsFor(state, input.attachmentDescriptions),
    original_messages: state.originalMessages,
    missing_info: missingInfo,
    duplicate_of: duplicateOf,
    status: computeStatus(state, missingInfo),
    dispatcher_confirmation_required: true,
    notes_for_dispatcher: dispatcherNotes(state, notes),
  };
}

/**
 * The ticket we can still produce with no working model at all. It is a real
 * ticket - valid against the schema, in the queue, with the customer's own
 * words attached - so an AI outage downgrades the service instead of dropping
 * the request.
 */
export function buildCodeOnlyTicket(state: CaseState, deps: BuildTicketDeps, reason: string): Ticket {
  const ticket = assemble({
    state,
    deps,
    summary: AI_UNAVAILABLE_SUMMARY,
    symptoms: state.facts.symptoms,
    errorCodes: state.facts.errorCodes,
    urgency: state.facts.urgencySuggested ?? "P3",
    urgencyReason:
      state.facts.urgencyReason ?? "Urgency not assessed automatically; dispatcher to review.",
    attachmentDescriptions: [],
    aiNotes: [reason],
  });

  // A ticket nobody has summarised always needs a human to read it.
  return {
    ...ticket,
    missing_info: [...new Set([...ticket.missing_info, "automatic summary unavailable"])],
    status: state.facts.safetyConcern ? "escalated_to_human_now" : "needs_info",
  };
}

/** What the ticket model is shown. Facts only, no instructions to follow. */
function caseSummaryForModel(state: CaseState): string {
  return JSON.stringify(
    {
      customer_verified: state.verified,
      reply_language: state.replyLanguage,
      facts: state.facts,
      attachments: state.attachments.map((attachment) => ({
        type: attachment.type,
        file: attachment.file,
        description_en: attachment.description_en,
        transcript_original: attachment.transcript_original,
        transcript_en: attachment.transcript_en,
        problem: attachment.problem,
      })),
      original_messages: state.originalMessages,
    },
    null,
    2,
  );
}

export interface BuiltTicket {
  ticket: Ticket;
  /** False when the model could not be used or its output was unusable. */
  aiUsed: boolean;
}

export async function buildTicket(
  state: CaseState,
  llm: LlmClient,
  deps: BuildTicketDeps,
): Promise<BuiltTicket> {
  const config = deps.config ?? getConfig();

  let draft: TicketDraftOutput;
  try {
    draft = await llm.generateStructured<TicketDraftOutput>({
      step: "ticket",
      system: TICKET_PROMPT,
      prompt: `Case facts and messages:\n${caseSummaryForModel(state)}`,
      schema: TICKET_SCHEMA,
    });
  } catch (error) {
    const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
    deps.logger.log("ticket_ai_failed", { caseId: state.caseId, error: message });
    return {
      ticket: buildCodeOnlyTicket(state, deps, "Ticket summary could not be generated (AI unavailable)."),
      aiUsed: false,
    };
  }

  const ticket = assemble({
    state,
    deps,
    summary: draft.issue_summary_en,
    // The model's wording, but the case's own lists win where it dropped one.
    symptoms: draft.symptoms.length > 0 ? draft.symptoms : state.facts.symptoms,
    errorCodes: draft.error_codes.length > 0 ? draft.error_codes : state.facts.errorCodes,
    urgency: draft.urgency_suggested,
    urgencyReason: draft.urgency_reason,
    attachmentDescriptions: draft.attachment_descriptions_en,
    aiNotes: draft.notes_for_dispatcher ? [draft.notes_for_dispatcher] : [],
  });

  const { valid, errors } = validateTicket(ticket, config);
  if (!valid) {
    // Never queue something the technicians' schema rejects; fall back to the
    // code-only shape, which is built from fields we control.
    deps.logger.log("ticket_invalid", { caseId: state.caseId, errors });
    return {
      ticket: buildCodeOnlyTicket(state, deps, `Generated ticket failed schema validation: ${errors}`),
      aiUsed: false,
    };
  }

  return { ticket, aiUsed: true };
}
