import { getConfig, type Config } from "../shared/config.ts";
import type { LlmClient } from "../shared/llm.ts";
import type { RunLogger } from "../shared/logger.ts";
import { createCaseStore, type CaseStore } from "./caseState.ts";
import { DESK_TIMEZONE } from "./hours.ts";
import { digitsOnly, normaliseDigits, scanReply } from "./guardrails.ts";
import { createCaseLlm } from "./llmFactory.ts";
import { createOutbox, type Outbox } from "./outbox.ts";
import {
  CONFIRMATION_PROMPT,
  CONFIRMATION_SCHEMA,
  render,
  type ConfirmationOutput,
} from "./prompts/index.ts";
import { createQueue, type Queue, type TicketEnvelope } from "./queue.ts";

/**
 * The human step. This is the only module in Part A that may put a visit time
 * in front of a customer: the assistant records what the customer asked for,
 * and nothing is agreed until a named dispatcher types it here.
 *
 * The model's only job in this file is translation. The English sentence is
 * written by code, and if the translation loses the ticket reference or a
 * digit of the time, the English goes out instead - a customer reading an
 * English confirmation is a small problem, a customer reading the wrong time
 * is a missed visit.
 */

export interface ApproveInput {
  date: string;
  windowFrom: string;
  windowTo: string;
  dispatcherName: string;
  /** Policy: an unverified customer must be called back before booking. */
  calledBackToVerify?: boolean;
}

export interface DispatcherDeps {
  config: Config;
  queue: Queue;
  outbox: Outbox;
  caseStore: CaseStore;
  llm: LlmClient;
  logger: RunLogger;
  now: () => Date;
}

export interface ApprovalResult {
  envelope: TicketEnvelope;
  /** What the customer was sent. */
  message: string;
  language: string;
  /** The English the translation was checked against, for the audit trail. */
  english: string;
  /** True when the translation was rejected and English went out instead. */
  usedEnglishFallback: boolean;
}

export class DispatcherError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DispatcherError";
  }
}

function buildDeps(caseId: string, overrides: Partial<DispatcherDeps>): DispatcherDeps {
  const config = overrides.config ?? getConfig();
  const supplied =
    overrides.llm && overrides.logger
      ? { client: overrides.llm, logger: overrides.logger }
      : createCaseLlm(caseId);

  return {
    config,
    queue: overrides.queue ?? createQueue(config),
    outbox: overrides.outbox ?? createOutbox(config),
    caseStore: overrides.caseStore ?? createCaseStore(config),
    llm: supplied.client,
    logger: supplied.logger,
    now: overrides.now ?? (() => new Date()),
  };
}

export function listQueue(overrides: Partial<DispatcherDeps> = {}): TicketEnvelope[] {
  const config = overrides.config ?? getConfig();
  const queue = overrides.queue ?? createQueue(config);
  return queue.list();
}

const URGENCY_ORDER = ["P1", "P2", "P3", "P4"];

/**
 * Worst first: anything escalated for safety, then by urgency, then newest.
 *
 * The last step is the only one that is about convenience rather than policy.
 * Tickets of the same urgency are interchangeable to the triage rules, and
 * the one that just arrived is the one the dispatcher is most likely to be
 * looking for - so it goes on top of its group rather than at the bottom.
 * Urgency still outranks it: a new P4 never jumps an older P1.
 *
 * This is the dispatcher's working order, so it belongs with the rest of the
 * dispatcher rules rather than in a page component.
 */
export function sortQueueForDispatcher(envelopes: TicketEnvelope[]): TicketEnvelope[] {
  return [...envelopes].sort((left, right) => {
    const escalated = (entry: TicketEnvelope) =>
      entry.ticket.status === "escalated_to_human_now" ? 0 : 1;
    if (escalated(left) !== escalated(right)) return escalated(left) - escalated(right);

    const urgency = (entry: TicketEnvelope) => {
      const index = URGENCY_ORDER.indexOf(entry.ticket.urgency_suggested);
      return index < 0 ? URGENCY_ORDER.length : index;
    };
    if (urgency(left) !== urgency(right)) return urgency(left) - urgency(right);

    return right.created_at.localeCompare(left.created_at);
  });
}

/** The machine form, stored on the envelope and sorted on. Not customer text. */
export function formatSlot(input: SlotFields): string {
  return `${input.date} ${input.windowFrom}-${input.windowTo}`;
}

const FRIENDLY_DATE = new Intl.DateTimeFormat("en-GB", {
  timeZone: DESK_TIMEZONE,
  weekday: "long",
  day: "numeric",
  month: "long",
  year: "numeric",
});

/**
 * What the customer actually reads: "Wednesday 9 December 2026, 10:00-12:00
 * (Dubai time)".
 *
 * "2026-12-09" is a date a technician can parse and a customer has to decode,
 * and the weekday is the part people really check a booking against. The zone
 * is named because a customer may not be in it.
 *
 * Built at midday UTC so the calendar day is the same in Dubai whatever the
 * offset is, then named by Intl in Dubai's zone - the +04 offset is never
 * written down here. The date and the times are the dispatcher's own Dubai
 * wall clock, so they are passed through untouched.
 */
export type SlotFields = Pick<ApproveInput, "date" | "windowFrom" | "windowTo">;

export function friendlySlot(input: SlotFields): string {
  const day = new Date(`${input.date}T12:00:00Z`);
  // An unparseable date must not lose the booking; the machine form is still
  // correct, just less pleasant.
  if (Number.isNaN(day.getTime())) return formatSlot(input);
  // en-GB writes "Wednesday, 9 December 2026"; the comma reads badly before
  // the second one in front of the times.
  const date = FRIENDLY_DATE.format(day).replace(",", "");
  return `${date}, ${input.windowFrom}-${input.windowTo} (Dubai time)`;
}

/** The exact English sentence the customer gets, written here and not by a model. */
export function confirmationEnglish(ticketId: string, slot: string): string {
  return (
    `Your service visit for ticket ${ticketId} is confirmed for ${slot}. ` +
    `Our team will contact you if anything changes.`
  );
}

/**
 * Checks a translation is still the same message: the reference and every
 * digit group of the slot must survive, and no price or cover claim may have
 * been added. Times are expected here, so the time rules are not applied.
 */
export function translationIsFaithful(
  translated: string,
  ticketId: string,
  slot: string,
): boolean {
  const normalised = normaliseDigits(translated);
  if (!normalised.includes(ticketId)) return false;

  for (const group of normaliseDigits(slot).split(/\D+/).filter(Boolean)) {
    if (!normalised.includes(group)) return false;
  }
  // The digit count must match too, so "10:00" cannot quietly become "1:00".
  if (digitsOnly(translated).length < digitsOnly(`${ticketId}${slot}`).length) return false;

  return scanReply(translated, { only: ["price", "warranty"] }).length === 0;
}

export async function approveVisit(
  ticketId: string,
  input: ApproveInput,
  overrides: Partial<DispatcherDeps> = {},
): Promise<ApprovalResult> {
  const config = overrides.config ?? getConfig();
  const queue = overrides.queue ?? createQueue(config);
  const found = queue.findByTicketId(ticketId);
  if (!found) throw new DispatcherError(`No ticket ${ticketId} in the queue.`);

  const deps = buildDeps(found.case_id, { ...overrides, config, queue });
  const { ticket } = found;

  if (found.dispatcher_state === "approved") {
    // Naming the time and the person is what makes this useful: the second
    // dispatcher can see whether the booking they were about to make is the
    // same one, without leaving the page.
    throw new DispatcherError(
      `Ticket ${ticketId} is already confirmed for ${found.confirmed_visit ?? "a visit"} ` +
        `by ${found.dispatcher_name ?? "another dispatcher"}. ` +
        `Reject it first if the visit has to change.`,
    );
  }
  if (found.dispatcher_state !== "pending") {
    throw new DispatcherError(`Ticket ${ticketId} has already been ${found.dispatcher_state}.`);
  }
  if (ticket.status === "needs_info") {
    throw new DispatcherError(
      `Ticket ${ticketId} is still missing information (${ticket.missing_info.join(", ")}). ` +
        `Complete it before confirming a visit.`,
    );
  }
  if (!ticket.customer_verified && input.calledBackToVerify !== true) {
    throw new DispatcherError(
      `Ticket ${ticketId} is from an unverified number. Call the customer back to confirm ` +
        `who they are, then approve with calledBackToVerify: true.`,
    );
  }
  if (!input.dispatcherName.trim()) {
    throw new DispatcherError("A dispatcher name is required: someone owns this confirmation.");
  }

  const slot = formatSlot(input);
  // Everything the customer sees, and everything the translation is checked
  // against, uses the readable form. The machine form is only stored.
  const readable = friendlySlot(input);
  const english = confirmationEnglish(ticketId, readable);
  const caseState = deps.caseStore.load(found.case_id);
  const language = caseState?.replyLanguage ?? ticket.customer_language ?? "en";

  let message = english;
  let usedEnglishFallback = false;

  if (language !== "en") {
    try {
      const translated = await deps.llm.generateStructured<ConfirmationOutput>({
        step: "chat",
        prompt: render(CONFIRMATION_PROMPT, {
          customer_language: language,
          ticket_id: ticketId,
          approved_slot: readable,
        }),
        schema: CONFIRMATION_SCHEMA,
      });

      if (translationIsFaithful(translated.message, ticketId, readable)) {
        message = translated.message;
      } else {
        usedEnglishFallback = true;
        deps.logger.log("confirmation_translation_rejected", {
          ticketId,
          language,
          translated: translated.message,
        });
      }
    } catch (error) {
      usedEnglishFallback = true;
      deps.logger.log("confirmation_translation_failed", {
        ticketId,
        language,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  const now = deps.now();
  const approved: TicketEnvelope = {
    ...found,
    dispatcher_state: "approved",
    confirmed_visit: slot,
    dispatcher_name: input.dispatcherName.trim(),
    updated_at: now.toISOString(),
    ticket: {
      ...ticket,
      notes_for_dispatcher: input.calledBackToVerify
        ? `${ticket.notes_for_dispatcher} Identity confirmed by call-back before booking.`.trim()
        : ticket.notes_for_dispatcher,
    },
  };
  deps.queue.replace(approved);

  deps.outbox.append({
    ts: now.toISOString(),
    case_id: found.case_id,
    ticket_id: ticketId,
    to_phone: ticket.contact_phone,
    language: usedEnglishFallback ? "en" : language,
    source: "dispatcher",
    text: message,
    fallback: usedEnglishFallback ? "confirmation_english" : null,
  });

  deps.logger.log("visit_confirmed", {
    ticketId,
    caseId: found.case_id,
    slot,
    dispatcher: approved.dispatcher_name,
    language: usedEnglishFallback ? "en" : language,
    usedEnglishFallback,
  });

  return {
    envelope: approved,
    message,
    language: usedEnglishFallback ? "en" : language,
    english,
    usedEnglishFallback,
  };
}

/** Rejecting sends the customer nothing: a human decides what to say next. */
export function rejectTicket(
  ticketId: string,
  reason: string,
  overrides: Partial<DispatcherDeps> = {},
): TicketEnvelope {
  const config = overrides.config ?? getConfig();
  const queue = overrides.queue ?? createQueue(config);
  const found = queue.findByTicketId(ticketId);
  if (!found) throw new DispatcherError(`No ticket ${ticketId} in the queue.`);
  if (found.dispatcher_state !== "pending") {
    throw new DispatcherError(`Ticket ${ticketId} has already been ${found.dispatcher_state}.`);
  }
  if (!reason.trim()) throw new DispatcherError("A reason is required to reject a ticket.");

  const now = (overrides.now ?? (() => new Date()))();
  const rejected: TicketEnvelope = {
    ...found,
    dispatcher_state: "rejected",
    rejected_reason: reason.trim(),
    updated_at: now.toISOString(),
  };
  queue.replace(rejected);
  return rejected;
}
