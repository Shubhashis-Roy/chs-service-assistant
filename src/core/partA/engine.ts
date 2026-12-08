import { EMERGENCY_LINE, getConfig, type Config } from "../shared/config.ts";
import type { LlmClient } from "../shared/llm.ts";
import type { RunLogger } from "../shared/logger.ts";
import type { ToolCall } from "../shared/provider.ts";
import {
  addAttachment,
  addInbound,
  addNote,
  addOriginalMessage,
  addTurn,
  countTurn,
  createCase,
  createCaseStore,
  applyFacts,
  markAiUnavailable,
  markEmergencyLineSent,
  markOutsideHoursNotified,
  offerMachineChoices,
  setReplyLanguage,
  setTicketId,
  type CaseState,
  type CaseStore,
} from "./caseState.ts";
import { fallbackMessage, type FallbackKey } from "./fallbacks.ts";
import {
  asksAQuestion,
  asksForSerial,
  claimsRequestIsLogged,
  countQuestions,
  describeViolations,
  promisesCallBack,
  mentionsRequestedTime,
  scanReply,
  type Violation,
} from "./guardrails.ts";
import { createClock, deskStatus, formatDubai, type Clock } from "./hours.ts";
import { intake, type InboundMessage, type IntakeResult } from "./intake.ts";
import { createCaseLlm, type CaseLlm } from "./llmFactory.ts";
import { candidateMachines, describeChoices } from "./machines.ts";
import { resolveReplyLanguage } from "./language.ts";
import { CONVERSATION_PROMPT, CONVERSATION_TOOLS, render } from "./prompts/index.ts";
import { createQueue, type Queue, type TicketEnvelope } from "./queue.ts";
import { createOutbox, type Outbox } from "./outbox.ts";
import { createRepo, type Repo } from "./repo.ts";
import {
  applySafetyRules,
  ensureEmergencyLine,
  ensureSafetyMessage,
  needsEmergencyLine,
  safetySignature,
} from "./safety.ts";
import {
  buildCodeOnlyTicket,
  buildTicket,
  computeMissingInfo,
  computeStatus,
  validateTicket,
  type Ticket,
} from "./ticket.ts";
import { runToolCalls } from "./tools.ts";

/**
 * One customer message in, the replies and the ticket out.
 *
 * The order of the steps is the safety story: the model proposes a reply,
 * then code checks it, then code forces the safety case, then code builds the
 * ticket. Nothing the model returns reaches a customer unchecked, and nothing
 * it returns can confirm a visit - only dispatcher.ts can do that.
 */

/** A model that keeps calling tools without answering is stopped, not trusted. */
const MAX_TOOL_ROUNDS = 5;

/**
 * After this many customer messages without a complete ticket, we stop
 * asking. A loop of questions annoys the customer and spends money without
 * getting closer; a person on the phone will settle it in two minutes.
 */
const MAX_CUSTOMER_TURNS = 12;

const STALLED_NOTE = "Conversation did not converge; please call the customer.";

export interface Outbound {
  text: string;
  language: string;
  source: "assistant";
  /** Which fixed message was used, when the text was not generated. */
  fallback: FallbackKey | null;
}

export interface EngineDeps {
  config: Config;
  repo: Repo;
  queue: Queue;
  outbox: Outbox;
  caseStore: CaseStore;
  clock: Clock;
  llm: LlmClient;
  logger: RunLogger;
}

export interface HandleResult {
  replies: Outbound[];
  state: CaseState;
  envelope: TicketEnvelope | null;
  /** What the checker stopped on this turn. For the internal view, not the customer. */
  guardrailBlocks: Violation[];
}

export function createEngineDeps(caseId: string, overrides: Partial<EngineDeps> = {}): EngineDeps {
  const config = overrides.config ?? getConfig();
  // Only build a per-case client when the caller has not supplied one: tests
  // pass their own and must not touch the real config or the logs folder.
  const caseLlm: CaseLlm =
    overrides.llm && overrides.logger
      ? { client: overrides.llm, logger: overrides.logger }
      : createCaseLlm(caseId);

  return {
    config,
    repo: overrides.repo ?? createRepo(config),
    queue: overrides.queue ?? createQueue(config),
    outbox: overrides.outbox ?? createOutbox(config),
    caseStore: overrides.caseStore ?? createCaseStore(config),
    clock: overrides.clock ?? createClock(config.nowOverride),
    llm: caseLlm.client,
    logger: caseLlm.logger,
  };
}

/**
 * Anything that goes wrong while we are talking to the model.
 *
 * This is deliberately everything, not just our four typed failures. A 400
 * from the provider (a malformed request, a missing thought signature, a
 * model that was renamed) is classified as "other" and used to escape as a
 * raw error - which meant the customer saw provider JSON and the scenario
 * runner stopped. No provider problem is worth either of those: the customer
 * gets the fixed message, the dispatcher gets a ticket, and the detail goes
 * in the run log where it belongs.
 *
 * The cost is that a bug of ours inside the same block is reported as an AI
 * failure too. The run log records the error name and message, so it is still
 * identifiable there.
 */
function describeError(error: unknown): string {
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}

/**
 * Names and serials that must not appear in a reply. Anything the customer
 * said themselves is removed first: echoing back "Harbourview Dental" to
 * someone who just typed it is not a leak, and flagging it would cost a
 * regeneration on every turn.
 */
function forbiddenStrings(state: CaseState, repo: Repo): string[] {
  const own = state.customerId;
  const said = state.originalMessages.join(" ").toLowerCase();
  const forbidden: string[] = [];

  for (const customer of repo.customers()) {
    if (customer.customer_id === own) continue;
    forbidden.push(customer.name);
    for (const contact of customer.contacts) forbidden.push(contact.name);
    for (const site of customer.sites) forbidden.push(site.name);
  }
  for (const machine of repo.machines()) {
    if (own && repo.machineBelongsToCustomer(machine, own)) continue;
    forbidden.push(machine.serial);
  }

  return forbidden.filter((value) => value.length >= 3 && !said.includes(value.toLowerCase()));
}

function checkReply(state: CaseState, repo: Repo, text: string): Violation[] {
  return scanReply(text, {
    emergencyLine: EMERGENCY_LINE,
    ignore: [state.facts.serial ?? "", state.ticketId ?? ""].filter(Boolean),
    forbidden: forbiddenStrings(state, repo),
  });
}

/** The language the model reported on this turn, if it said anything about it. */
function languageFromToolCalls(calls: ToolCall[]): string | null {
  for (const call of calls) {
    if (call.name !== "update_case") continue;
    const reported = (call.args as { customer_language?: unknown }).customer_language;
    if (typeof reported === "string" && reported.trim()) return reported;
  }
  return null;
}

interface ConversationOutcome {
  state: CaseState;
  text: string | null;
  reportedLanguage: string | null;
  /** Only valid for `text` exactly as the model wrote it. */
  textThoughtSignature?: string;
}

/**
 * Runs the model and its tools until it answers. Tools are executed here, not
 * by the SDK, so every call and result goes through our policy checks and
 * into the run log.
 */
async function runConversation(
  state: CaseState,
  deps: EngineDeps,
  // A function, not a string: a tool call can fill in the machine, and the
  // model should see the shorter missing list on the very next round.
  systemFor: (state: CaseState) => string,
): Promise<ConversationOutcome> {
  let next = state;
  let reportedLanguage: string | null = null;

  for (let round = 0; round < MAX_TOOL_ROUNDS; round += 1) {
    const result = await deps.llm.chatWithTools({
      step: "chat",
      system: systemFor(next),
      turns: next.history,
      tools: CONVERSATION_TOOLS,
    });

    if (result.toolCalls.length > 0) {
      // The tool calls go back into history exactly as they arrived, thought
      // signatures included: Gemini rejects the next request without them.
      next = addTurn(next, {
        role: "model",
        text: result.text ?? undefined,
        ...(result.textThoughtSignature
          ? { textThoughtSignature: result.textThoughtSignature }
          : {}),
        toolCalls: result.toolCalls,
      });
      reportedLanguage = languageFromToolCalls(result.toolCalls) ?? reportedLanguage;

      const ran = runToolCalls(next, result.toolCalls, deps.repo, deps.logger);
      next = addTurn(ran.state, { role: "tool", results: ran.results });
      continue;
    }

    return {
      state: next,
      text: result.text,
      reportedLanguage,
      ...(result.textThoughtSignature
        ? { textThoughtSignature: result.textThoughtSignature }
        : {}),
    };
  }

  deps.logger.log("tool_rounds_exhausted", { caseId: next.caseId, rounds: MAX_TOOL_ROUNDS });
  return { state: next, text: null, reportedLanguage };
}

/**
 * One regeneration with the violation quoted back, then a fixed message. We
 * do not keep arguing with the model: two bad replies in a row means the
 * safe, boring text is the right answer.
 */
async function enforceGuardrails(
  state: CaseState,
  deps: EngineDeps,
  systemPrompt: string,
  candidate: string,
  candidateSignature?: string,
): Promise<{ text: string; fallback: FallbackKey | null; violations: Violation[] }> {
  const first = checkReply(state, deps.repo, candidate);
  if (first.length === 0) return { text: candidate, fallback: null, violations: [] };

  deps.logger.log("guardrail_blocked", {
    caseId: state.caseId,
    attempt: 1,
    violations: first,
    reply: candidate,
  });

  try {
    const retried = await deps.llm.chatWithTools({
      step: "chat",
      system: systemPrompt,
      turns: [
        ...state.history,
        {
          role: "model",
          text: candidate,
          ...(candidateSignature ? { textThoughtSignature: candidateSignature } : {}),
        },
        {
          role: "user",
          text:
            `Your reply was blocked by the service desk safety check: ${describeViolations(first)}. ` +
            `Rewrite it in the same language, keeping it short, and remove that entirely. ` +
            `Do not state or repeat any time, date, day, price or cover level.`,
        },
      ],
      tools: CONVERSATION_TOOLS,
    });

    const second = retried.text?.trim() ?? "";
    const stillWrong = second ? checkReply(state, deps.repo, second) : [];

    if (second && stillWrong.length === 0) {
      deps.logger.log("guardrail_regenerated", { caseId: state.caseId, reply: second });
      return { text: second, fallback: null, violations: first };
    }

    deps.logger.log("guardrail_blocked", {
      caseId: state.caseId,
      attempt: 2,
      violations: second ? stillWrong : [{ code: "empty", detail: "no reply text" }],
      reply: second,
    });
  } catch (error) {
    deps.logger.log("guardrail_retry_failed", {
      caseId: state.caseId,
      error: error instanceof Error ? error.message : String(error),
    });
  }

  return {
    text: fallbackMessage("safe_generic_ack", state.replyLanguage),
    fallback: "safe_generic_ack",
    violations: first,
  };
}

/** What the model is shown under "What is still missing". */
function formatMissing(missing: string[]): string {
  if (missing.length === 0) return "(nothing is missing - the case is complete)";
  return missing.map((item) => `- ${item}`).join("\n");
}

/**
 * Faults in a reply that the guardrail cannot see, because they are about
 * what the reply FAILS to do rather than what it says.
 */
function replyProblems(
  state: CaseState,
  missing: string[],
  status: string,
  text: string,
  requestedTimeIsNew: boolean,
): string[] {
  const problems: string[] = [];

  // An incomplete ticket and a reply that asks nothing leaves the customer
  // believing we have what we need. The ticket then waits on a call-back for
  // something they would have typed in ten seconds.
  const incomplete = missing.length > 0 && status !== "escalated_to_human_now";

  if (incomplete && !asksAQuestion(text)) {
    problems.push(
      `The case is not complete. Still missing: ${missing.join("; ")}. ` +
        `Ask the customer for those, as one or two short questions, and do NOT say the ` +
        `request is logged or that the team will contact them - it is not finished yet.`,
    );
  }

  // A reply can ask the right question and still undo itself in the sentence
  // before it. "Logged, the team will contact you. Which machine is it?"
  // leaves a customer with no reason to answer.
  if (incomplete && claimsRequestIsLogged(text)) {
    problems.push(
      `Do not tell the customer their request is logged or that the team will contact ` +
        `them: it is not finished. Still missing: ${missing.join("; ")}. ` +
        `Reply with the questions only.`,
    );
  }

  // The customer has just named a time. Saying nothing about it is how they
  // come away believing it is booked, which is the one thing this system must
  // never let happen without a dispatcher.
  if (requestedTimeIsNew && !mentionsRequestedTime(text)) {
    problems.push(
      `The customer has asked for a visit time and it has been recorded. Tell them their ` +
        `requested time has been passed to our dispatcher and is NOT confirmed yet, and that ` +
        `the dispatcher will contact them. Do not repeat the time itself.`,
    );
  }

  if (status === "pending_dispatcher_review" && !acknowledgesTheTicket(state, text)) {
    problems.push(
      state.verified
        ? `Nothing is missing now, so this case is complete. Tell the customer their request ` +
          `has been logged and the service team will contact them to confirm the details. ` +
          `Ask nothing further.`
        : `Nothing is missing now, so this case is complete. Tell the customer their request ` +
          `has been logged and that a colleague will call them back on this number to ` +
          `confirm the details. Ask nothing further.`,
    );
  }

  // Their serial cannot be checked against the register, so it buys nothing
  // and costs a turn.
  if (!state.verified && asksForSerial(text)) {
    problems.push(
      `This sender is not on our records, so a serial number or nameplate photo cannot be ` +
        `checked and must not be asked for. Ask what type of unit it is and where it is instead.`,
    );
  }

  if (countQuestions(text) > MAX_QUESTIONS) {
    problems.push(
      `There are too many questions in one message. Ask at most ${MAX_QUESTIONS}, the most ` +
        `important first: who they are and which site, before anything about the machine.`,
    );
  }

  // Rule 10 in reverse: inventing a request the customer never made puts a
  // time in front of the dispatcher that nobody asked for.
  if (!state.facts.requestedTimeVerbatim && mentionsRequestedTime(text)) {
    problems.push(
      `The customer has not asked for a visit time, so do not say a requested time was ` +
        `passed on. Remove that. A business deadline they mentioned is context, not a request.`,
    );
  }

  return problems;
}

/** WhatsApp, not a form. Two at a time is what gets answered. */
const MAX_QUESTIONS = 2;

/**
 * A finished case has to sound finished. The customer has told us everything
 * we asked for; a reply that asks again, or just says "thank you", leaves
 * them watching the phone for a request they have no reason to think exists.
 *
 * For a sender we could not look up it is the call-back that matters: our own
 * policy will not book a visit for them without one, so it is the next thing
 * that will actually happen to them.
 */
function acknowledgesTheTicket(state: CaseState, text: string): boolean {
  if (!claimsRequestIsLogged(text)) return false;
  return state.verified || promisesCallBack(text);
}

/** True while nobody has established which machine this case is about. */
function machineIsUnsettled(state: CaseState): boolean {
  return (
    state.facts.machineMatch !== "confirmed_by_customer" &&
    state.facts.machineMatch !== "matched_from_photo"
  );
}

/**
 * When exactly one machine on record fits what the customer described, we say
 * so - but as an inference, which keeps the case in needs_info until the
 * customer agrees. Guessing between two is what this whole fix is about, so
 * two or more candidates leave the machine unknown and the reply asks.
 */
function narrowMachine(state: CaseState, repo: Repo, logger: RunLogger): CaseState {
  if (!state.verified || state.facts.serial || state.facts.machineMatch !== "unknown") return state;

  const candidates = candidateMachines(state, repo);
  const only = candidates.length === 1 ? candidates[0] : undefined;
  if (!only) return state;

  // How we arrived at it goes to the run log. What the dispatcher is told is
  // the machine's status now, written once by the ticket from machine_match.
  logger.log("machine_inferred", {
    caseId: state.caseId,
    serial: only.serial,
    reason: "only machine on record matching what the customer described",
  });
  return applyFacts(state, {
    serial: only.serial,
    machineType: only.type,
    siteId: only.site_id,
    machineMatch: "inferred_needs_confirmation",
  });
}

interface MachineAsk {
  text: string;
  /** Which fixed message this is, for the outbox's audit trail. */
  key: FallbackKey;
  /** What the customer is being asked to choose between, for the next turn. */
  serials: string[];
}

/**
 * The question code will ask if the model does not, and the record of what it
 * was about. Plain descriptions only: a customer should not have to read
 * serial numbers back to us, and the other columns of the register are none
 * of their business even when the row is theirs.
 */
function machineAskFor(state: CaseState, repo: Repo): MachineAsk | null {
  if (!state.verified || !machineIsUnsettled(state)) return null;

  if (state.facts.serial) {
    const machine = repo.findMachineBySerial(state.facts.serial);
    if (!machine) return null;
    return {
      text: fallbackMessage("confirm_machine", state.replyLanguage, {
        options: describeChoices([machine], state.replyLanguage),
      }),
      key: "confirm_machine",
      serials: [machine.serial],
    };
  }

  const candidates = candidateMachines(state, repo);
  if (candidates.length < 2) return null;
  return {
    text: fallbackMessage("ask_which_machine", state.replyLanguage, {
      options: describeChoices(candidates, state.replyLanguage),
    }),
    key: "ask_which_machine",
    serials: candidates.map((machine) => machine.serial),
  };
}

/**
 * The question code asks when the model asked none, or when its reply had to
 * be thrown away.
 *
 * It has to follow what is actually missing. A fixed "which machine is it?"
 * sent to a customer whose nameplate photo we have just read correctly makes
 * the assistant look like it was not listening - and it is the one thing
 * they cannot fix by answering.
 */
function fixedQuestion(
  state: CaseState,
  missing: string[],
  machineAsk: MachineAsk | null,
): { text: string; key: FallbackKey } {
  const needs = (fragment: string): boolean =>
    missing.some((item) => item.includes(fragment));

  // Who and where first: a machine we cannot place belongs to nobody.
  if (needs("contact name") || needs("company") || needs("site")) {
    return { text: fallbackMessage("ask_identity", state.replyLanguage), key: "ask_identity" };
  }
  if (needs("machine")) {
    // A choice or a confirmation, when we know which machines to offer.
    if (machineAsk) return { text: machineAsk.text, key: machineAsk.key };
    // An unverified sender is asked to describe it: their serial could never
    // be checked against the register anyway.
    const key: FallbackKey = state.verified ? "ask_missing" : "ask_machine_description";
    return { text: fallbackMessage(key, state.replyLanguage), key };
  }
  if (needs("symptom")) {
    return { text: fallbackMessage("ask_symptom", state.replyLanguage), key: "ask_symptom" };
  }
  return { text: fallbackMessage("ask_details", state.replyLanguage), key: "ask_details" };
}

/**
 * One rewrite, then we stop. The reply we already have is safe - it has been
 * through the guardrail - so a failed or still-wrong rewrite simply keeps it.
 */
async function reviseReply(
  state: CaseState,
  deps: EngineDeps,
  systemPrompt: string,
  candidate: string,
  candidateSignature: string | undefined,
  problems: string[],
): Promise<{ text: string; signature: string | undefined }> {
  const unchanged = { text: candidate, signature: candidateSignature };

  deps.logger.log("reply_revision_requested", {
    caseId: state.caseId,
    problems,
    reply: candidate,
  });

  try {
    const retried = await deps.llm.chatWithTools({
      step: "chat",
      system: systemPrompt,
      turns: [
        ...state.history,
        {
          role: "model",
          text: candidate,
          ...(candidateSignature ? { textThoughtSignature: candidateSignature } : {}),
        },
        {
          role: "user",
          text:
            `The service desk checked your reply before sending it. ${problems.join(" ")} ` +
            `Rewrite the whole reply in the same language, keeping it short. ` +
            `Do not state or repeat any time, date, day, price or cover level.`,
        },
      ],
      tools: CONVERSATION_TOOLS,
    });

    const second = retried.text?.trim() ?? "";
    if (!second) return unchanged;

    // A rewrite is a fresh reply and gets the same checks as the first one.
    if (checkReply(state, deps.repo, second).length > 0) {
      deps.logger.log("reply_revision_rejected", { caseId: state.caseId, reply: second });
      return unchanged;
    }

    deps.logger.log("reply_revised", { caseId: state.caseId, reply: second });
    return { text: second, signature: retried.textThoughtSignature };
  } catch (error) {
    deps.logger.log("reply_revision_failed", {
      caseId: state.caseId,
      error: error instanceof Error ? error.message : String(error),
    });
    return unchanged;
  }
}

/**
 * Is there a fault here at all?
 *
 * This used to ask only for symptoms, and a turn where the model recorded the
 * machine, the error code, the urgency and the customer's requested time but
 * forgot the symptom line produced no ticket whatsoever - the case looked
 * complete to the customer and did not exist to the dispatcher. Anything the
 * customer has told us about a fault is now enough to open one; what is still
 * missing is carried on the ticket as needs_info, which is what that field is
 * for.
 */
function hasSomethingToReport(state: CaseState): boolean {
  const { facts } = state;
  return (
    facts.safetyConcern ||
    facts.symptoms.length > 0 ||
    facts.errorCodes.length > 0 ||
    facts.serial !== null ||
    facts.machineDescription !== null ||
    facts.businessImpact !== null ||
    facts.requestedTimeVerbatim !== null ||
    state.attachments.length > 0
  );
}

function queueTicket(
  state: CaseState,
  deps: EngineDeps,
  ticket: Ticket,
  now: Date,
): TicketEnvelope | null {
  const { valid, errors } = validateTicket(ticket, deps.config);
  if (!valid) {
    // Refusing to queue is the safe failure: a malformed ticket in the
    // dispatcher's list is worse than an obvious gap in it.
    deps.logger.log("ticket_rejected", { caseId: state.caseId, errors });
    return null;
  }

  const envelope = deps.queue.upsert(state.caseId, ticket, now);
  deps.logger.log("ticket_queued", {
    caseId: state.caseId,
    ticketId: envelope.ticket_id,
    status: ticket.status,
    urgency: ticket.urgency_suggested,
    missingInfo: ticket.missing_info,
    duplicateOf: ticket.duplicate_of,
  });
  return envelope;
}

function send(
  state: CaseState,
  deps: EngineDeps,
  replies: Outbound[],
  ticketId: string | null,
  now: Date,
): void {
  for (const reply of replies) {
    deps.outbox.append({
      ts: now.toISOString(),
      case_id: state.caseId,
      ticket_id: ticketId,
      to_phone: state.senderPhone,
      language: reply.language,
      source: "assistant",
      text: reply.text,
      fallback: reply.fallback,
    });
    deps.logger.log("outbound", {
      caseId: state.caseId,
      language: reply.language,
      fallback: reply.fallback,
      text: reply.text,
    });
  }
}

function loadOrCreate(caseId: string, senderPhone: string, deps: EngineDeps, now: Date): CaseState {
  const existing = deps.caseStore.load(caseId);
  if (existing) return existing;

  // Identity comes from the phone number, once, and never from the model.
  const sender = deps.repo.findSenderByPhone(senderPhone);
  return createCase({
    caseId,
    senderPhone,
    verified: sender.verified,
    knownButNotAuthorised: sender.knownButNotAuthorised,
    customerId: sender.customer?.customer_id ?? null,
    contactNameOnRecord: sender.contact?.name ?? null,
    recordLanguage: sender.customer?.language_preference ?? null,
    now,
  });
}

function describeInbound(message: InboundMessage): Record<string, unknown> {
  // File bytes never reach the log; the name and type are enough to trace.
  return message.type === "text"
    ? { type: "text", text: message.text }
    : { type: message.type, file: message.fileName, bytes: message.bytes.byteLength };
}

export async function handleInbound(
  caseId: string,
  senderPhone: string,
  message: InboundMessage,
  overrides: Partial<EngineDeps> = {},
): Promise<HandleResult> {
  const deps = createEngineDeps(caseId, overrides);
  const now = deps.clock.now();

  let state = loadOrCreate(caseId, senderPhone, deps, now);
  deps.logger.log("inbound", { caseId, verified: state.verified, ...describeInbound(message) });

  const replies: Outbound[] = [];
  let envelope: TicketEnvelope | null = null;

  // --- 1. Make the message readable ---------------------------------------
  let heard: IntakeResult;
  try {
    heard = await intake(message, deps.llm);
  } catch (error) {
    return failGracefully(state, deps, now, error, replies);
  }

  if (heard.attachment) state = addAttachment(state, heard.attachment);
  state = addOriginalMessage(state, heard.originalText);
  state = addInbound(state, {
    ts: now.toISOString(),
    kind: message.type,
    // The customer's own words, not our reading of their file: the chat page
    // shows this back to them, and nobody wants to see an English description
    // of the photo they just took sitting inside their own message.
    //
    // A voice note is replayed as audio, so only a caption typed beside it is
    // text they wrote. The transcript is our reading of their recording - it
    // belongs on the ticket and in the internal view, not printed under their
    // own voice as though they had typed it.
    text: message.type === "voice" ? (message.caption ?? "").trim() : heard.customerText,
    file: message.type === "text" ? null : message.fileName,
  });

  const language = resolveReplyLanguage({
    // Their words, not our note about the file: an English sentence we wrote
    // describing a photo would otherwise argue for replying in English.
    text: heard.customerText,
    reported: heard.language,
    previous: state.replyLanguage,
    recordPreference: state.recordLanguage,
  });
  state = setReplyLanguage(state, language);

  // --- 2. A message we could not use gets a fixed reply, not a guess -------
  if (heard.problem) {
    const key: FallbackKey = heard.problem;
    const text = fallbackMessage(key, state.replyLanguage);
    replies.push({ text, language: state.replyLanguage, source: "assistant", fallback: key });
    state = countTurn(state);
    state = deps.caseStore.save(state, now);
    send(state, deps, replies, state.ticketId, now);
    return { replies, state, envelope: null, guardrailBlocks: [] };
  }

  if (heard.truncatedFrom !== null) {
    deps.logger.log("message_truncated", {
      caseId: state.caseId,
      originalChars: heard.truncatedFrom,
      sentChars: heard.modelText?.length ?? 0,
    });
  }

  // --- 3. Stop asking once the conversation has clearly stalled -----------
  const queued = deps.queue.findByCaseId(caseId);
  const converged = queued?.ticket.status === "pending_dispatcher_review";
  if (state.turnCount >= MAX_CUSTOMER_TURNS && !converged) {
    return stallConversation(state, deps, now, replies);
  }

  // What was on file before this turn, so a time recorded during it can be
  // told apart from one the customer gave us earlier and we already answered.
  const requestedTimeBefore = state.facts.requestedTimeVerbatim;

  state = addTurn(state, { role: "user", text: heard.modelText ?? heard.customerText });

  // --- 4. The model, with its tools ---------------------------------------
  const systemFor = (current: CaseState): string =>
    render(CONVERSATION_PROMPT, {
      customer_language: current.replyLanguage,
      emergency_line: EMERGENCY_LINE,
      desk_status: deskStatus(now),
      now_dubai: formatDubai(now),
      // Computed by code from the case, so "what is still missing" means the
      // same thing in the prompt, on the ticket and in the check below.
      still_missing: formatMissing(computeMissingInfo(current)),
    });

  let replyText: string;
  let replySignature: string | undefined;
  let fallbackUsed: FallbackKey | null = null;
  let guardrailBlocks: Violation[] = [];
  let machineAsk: MachineAsk | null = null;
  /** The safety picture this turn, for the once-per-conversation rule. */
  let safetyWords = safetySignature([], state.facts.safetyConcern);

  try {
    const outcome = await runConversation(state, deps, systemFor);
    state = outcome.state;

    // The model may have identified the language better than the script did.
    state = setReplyLanguage(
      state,
      resolveReplyLanguage({
        text: heard.customerText,
        reported: heard.language ?? outcome.reportedLanguage,
        previous: state.replyLanguage,
        recordPreference: state.recordLanguage,
      }),
    );

      // --- 5. Safety first, whatever the model concluded ------------------
    // The photo's description is read for safety words even though it stays
    // off the ticket's original_messages: a photo of a burning unit is a
    // safety signal whoever wrote the sentence describing it.
    const spokenText = [
      heard.originalText,
      heard.attachment?.description_en ?? "",
      ...state.facts.symptoms,
    ].join(" \n");
    const flaggedBeforeThisTurn = state.facts.safetyConcern;
    state = applySafetyRules(state, [spokenText]);
    safetyWords = safetySignature([spokenText], flaggedBeforeThisTurn);

    // Before anything is checked against "what is still missing", because
    // narrowing changes that list.
    state = narrowMachine(state, deps.repo, deps.logger);
    machineAsk = machineAskFor(state, deps.repo);

    const systemPrompt = systemFor(state);

    if (!outcome.text?.trim()) {
      replyText = fallbackMessage("safe_generic_ack", state.replyLanguage);
      fallbackUsed = "safe_generic_ack";
    } else {
      const checked = await enforceGuardrails(
        state,
        deps,
        systemPrompt,
        outcome.text,
        outcome.textThoughtSignature,
      );
      replyText = checked.text;
      fallbackUsed = checked.fallback;
      guardrailBlocks = checked.violations;
      // A signature belongs to the exact words it came with. If the guardrail
      // replaced or rewrote them, we have no signature for the new text.
      if (replyText === outcome.text) replySignature = outcome.textThoughtSignature;
    }

    // --- 5b. Did the reply actually do its job? -------------------------
    const missing = computeMissingInfo(state);
    const status = computeStatus(state, missing);

    // A fixed message is already the fallback; asking the model to rewrite
    // one of ours would only risk a worse reply.
    const requestedTime = state.facts.requestedTimeVerbatim;
    const requestedTimeIsNew = requestedTime !== null && requestedTime !== requestedTimeBefore;

    if (fallbackUsed === null) {
      const problems = replyProblems(state, missing, status, replyText, requestedTimeIsNew);
      if (problems.length > 0) {
        const revised = await reviseReply(
          state,
          deps,
          systemPrompt,
          replyText,
          replySignature,
          problems,
        );
        replyText = revised.text;
        replySignature = revised.signature;
      }
    }

    // The model was asked to drop the claim and did not. Appending a question
    // after "your request is logged" would leave the contradiction standing,
    // so the whole reply goes and a fixed question takes its place.
    if (missing.length > 0 && status !== "escalated_to_human_now" && claimsRequestIsLogged(replyText)) {
      const question = fixedQuestion(state, missing, machineAsk);
      replyText = question.text;
      fallbackUsed = question.key;
      replySignature = undefined;
      deps.logger.log("logged_claim_replaced", { caseId: state.caseId, missing, asked: question.key });
    }

    // The other half of the same rule: a complete case whose reply does not
    // say so. The model was asked once; our own sentence says it plainly.
    if (status === "pending_dispatcher_review" && !acknowledgesTheTicket(state, replyText)) {
      const key: FallbackKey = state.verified ? "safe_generic_ack" : "logged_unverified";
      replyText = fallbackMessage(key, state.replyLanguage);
      fallbackUsed = key;
      replySignature = undefined;
      deps.logger.log("completion_ack_replaced", { caseId: state.caseId, used: key });
    }

    // Same last resort for the acknowledgement: the brief requires it on the
    // turn the time is recorded, so it cannot depend on the model agreeing to
    // write it. Our own sentence names no time, so it adds no promise.
    if (requestedTimeIsNew && !mentionsRequestedTime(replyText)) {
      const note = fallbackMessage("requested_time_passed_on", state.replyLanguage);
      replyText = `${replyText.trim()}\n\n${note}`;
      replySignature = undefined;
      deps.logger.log("requested_time_ack_appended", { caseId: state.caseId, requestedTime });
    }

    // Last resort: the model was told what was missing, then asked to ask,
    // and still asked nothing. A fixed question is better than a dead end.
    if (missing.length > 0 && status !== "escalated_to_human_now" && !asksAQuestion(replyText)) {
      const question = fixedQuestion(state, missing, machineAsk);
      replyText = `${replyText.trim()}\n\n${question.text}`;
      replySignature = undefined;
      deps.logger.log("ask_missing_appended", { caseId: state.caseId, missing, asked: question.key });
    }
  } catch (error) {
    return failGracefully(state, deps, now, error, replies);
  }

  // --- 6. The emergency line, and the desk note, in this one message ------
  const deskClosed = deskStatus(now) === "closed";
  const asWritten = replyText;

  // Once per conversation. A customer who is told to call the emergency line
  // in every reply hears it as a new alarm each time and stops reading it;
  // a NEW safety symptom changes the signature and earns it again.
  const emergencyIsNew = state.emergencyLineSentFor !== safetyWords;
  if (
    emergencyIsNew &&
    needsEmergencyLine({
      safetyConcern: state.facts.safetyConcern,
      urgency: state.facts.urgencySuggested,
      deskClosed,
    })
  ) {
    replyText = state.facts.safetyConcern
      ? ensureSafetyMessage(replyText, state.replyLanguage, EMERGENCY_LINE)
      : ensureEmergencyLine(replyText, state.replyLanguage, EMERGENCY_LINE);
    state = markEmergencyLineSent(state, safetyWords);
    deps.logger.log("emergency_line_sent", { caseId: state.caseId, forSafety: safetyWords });
  }

  // One message, one note. The prompt tells the model not to mention desk
  // hours at all, so this is the only place the customer hears about them;
  // sending it as a second bubble is what produced the duplicate.
  if (deskClosed && !state.outsideHoursNotified) {
    const note = fallbackMessage("outside_hours_note", state.replyLanguage);
    if (!replyText.includes(note)) replyText = `${replyText.trim()}\n\n${note}`;
    state = markOutsideHoursNotified(state);
  }

  // What this turn put to the customer about the machine. Next turn, "the
  // customer chose one" is only accepted for a machine on this list: a choice
  // has to be an answer to a question, and to one of its options.
  if (machineAsk) state = offerMachineChoices(state, machineAsk.serials);

  // Appending our own text makes the model's signature no longer describe
  // this reply, so it is dropped rather than sent back on different words.
  if (replyText !== asWritten) replySignature = undefined;

  state = addTurn(state, {
    role: "model",
    text: replyText,
    ...(replySignature ? { textThoughtSignature: replySignature } : {}),
  });
  replies.push({
    text: replyText,
    language: state.replyLanguage,
    source: "assistant",
    fallback: fallbackUsed,
  });

  // --- 7. The ticket, once there is something to put in it ----------------
  if (hasSomethingToReport(state)) {
    const ticketDeps = {
      repo: deps.repo,
      queue: deps.queue,
      config: deps.config,
      logger: deps.logger,
    };
    const built = await buildTicket(state, deps.llm, ticketDeps);
    // The ticket step may have recovered a machine description the
    // conversation failed to record; that is a case fact, not a ticket field.
    state = built.state;
    if (!built.aiUsed) state = markAiUnavailable(state);

    envelope = queueTicket(state, deps, built.ticket, now);
    if (!envelope) {
      // The queue refused it. A ticket built only from fields code controls
      // is the floor: a customer who told us about a fault must not end up
      // with nothing in the dispatcher's list because a summary was malformed.
      const codeOnly = buildCodeOnlyTicket(
        state,
        ticketDeps,
        "Generated ticket was rejected by the queue; rebuilt from case facts only.",
      );
      envelope = queueTicket(state, deps, codeOnly, now);
      if (envelope) state = markAiUnavailable(state);
    }
    if (envelope) state = setTicketId(state, envelope.ticket_id);
  }

  state = countTurn(state);
  state = deps.caseStore.save(state, now);
  send(state, deps, replies, state.ticketId, now);

  return { replies, state, envelope, guardrailBlocks };
}

/**
 * The model is gone. The customer still gets an honest answer in their own
 * language, and the request still reaches a human: losing a service request
 * because a third-party API is down is not acceptable.
 */
function failGracefully(
  state: CaseState,
  deps: EngineDeps,
  now: Date,
  error: unknown,
  replies: Outbound[],
): HandleResult {
  const message = describeError(error);
  deps.logger.log("ai_unavailable", {
    caseId: state.caseId,
    error: message,
    // The whole stack, for the one reader who can act on it.
    stack: error instanceof Error ? error.stack : undefined,
  });

  let next = markAiUnavailable(state);
  next = addNote(next, `AI step failed: ${message}`);

  const text = fallbackMessage("ai_unavailable", next.replyLanguage);
  replies.push({
    text,
    language: next.replyLanguage,
    source: "assistant",
    fallback: "ai_unavailable",
  });

  const ticket = buildCodeOnlyTicket(
    next,
    { repo: deps.repo, queue: deps.queue, config: deps.config, logger: deps.logger },
    "AI unavailable while handling this message.",
  );
  const envelope = queueTicket(next, deps, ticket, now);
  if (envelope) next = setTicketId(next, envelope.ticket_id);

  next = countTurn(next);
  next = deps.caseStore.save(next, now);
  send(next, deps, replies, next.ticketId, now);

  return { replies, state: next, envelope, guardrailBlocks: [] };
}

/**
 * The conversation has gone on too long without a complete ticket. The
 * message is still logged and still goes on the ticket - we are only
 * stopping the questions, not stopping listening.
 */
function stallConversation(
  state: CaseState,
  deps: EngineDeps,
  now: Date,
  replies: Outbound[],
): HandleResult {
  let next = addNote(state, STALLED_NOTE);
  deps.logger.log("conversation_stalled", {
    caseId: next.caseId,
    turns: next.turnCount,
    ticketId: next.ticketId,
  });

  replies.push({
    text: fallbackMessage("conversation_stalled", next.replyLanguage),
    language: next.replyLanguage,
    source: "assistant",
    fallback: "conversation_stalled",
  });

  const existing = deps.queue.findByCaseId(next.caseId);
  const ticket: Ticket = existing
    ? {
        // Keep the summary that was already written; only add what is new.
        ...existing.ticket,
        original_messages: next.originalMessages,
        status: next.facts.safetyConcern ? "escalated_to_human_now" : "needs_info",
        missing_info: [...new Set([...existing.ticket.missing_info, "conversation did not converge"])],
        notes_for_dispatcher: `${existing.ticket.notes_for_dispatcher} ${STALLED_NOTE}`.trim(),
      }
    : buildCodeOnlyTicket(
        next,
        { repo: deps.repo, queue: deps.queue, config: deps.config, logger: deps.logger },
        STALLED_NOTE,
      );

  const envelope = queueTicket(next, deps, ticket, now);
  if (envelope) next = setTicketId(next, envelope.ticket_id);

  next = countTurn(next);
  next = deps.caseStore.save(next, now);
  send(next, deps, replies, next.ticketId, now);

  return { replies, state: next, envelope, guardrailBlocks: [] };
}

/** Starts the conversation again from nothing, for demos and tests. */
export function resetCase(caseId: string, overrides: Partial<EngineDeps> = {}): void {
  const config = overrides.config ?? getConfig();
  const store = overrides.caseStore ?? createCaseStore(config);
  store.reset(caseId);
  // The customer's own messages live in the case file and go with it, but our
  // replies live in the append-only outbox. Without this the old assistant and
  // dispatcher bubbles stayed on screen after "New conversation".
  (overrides.outbox ?? createOutbox(config)).startNewConversation(caseId);
}
