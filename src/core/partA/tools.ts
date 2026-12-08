import type { RunLogger } from "../shared/logger.ts";
import type { ToolCall, ToolResult } from "../shared/provider.ts";
import {
  addNote,
  applyFacts,
  type CaseState,
  type FactPatch,
  type MachineMatch,
  type Urgency,
} from "./caseState.ts";
import { namesATime } from "./guardrails.ts";
import {
  candidateMachines,
  compactSerial,
  serialReadFromPhoto,
  serialStatedByCustomer,
} from "./machines.ts";
import type { CaseUpdate, MachineSource } from "./prompts/conversation.ts";
import { normaliseSerial, type Machine, type Repo } from "./repo.ts";

/**
 * The implementations behind the tool declarations in prompts/. Three
 * decisions are enforced here rather than in the prompt, because a prompt is
 * guidance and this is policy:
 *
 * 1. Every lookup is bound to the REAL sender phone held in the case. The
 *    model cannot pass a phone number, so it cannot ask about anyone else.
 * 2. An unverified sender gets nothing back from the records - not even
 *    whether a serial exists, since "that serial is not yours" would still
 *    confirm that it is someone's.
 * 3. No result ever carries contract_id, warranty_end or a response target.
 *    The model cannot leak a fact it was never given.
 */

export interface ToolRunResult {
  state: CaseState;
  results: ToolResult[];
}

const UNVERIFIED_REASON = "sender not verified";

type UnknownRecord = Record<string, unknown>;

function asString(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}

function asStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const items = value.filter((item): item is string => typeof item === "string");
  return items.length > 0 ? items : undefined;
}

const URGENCIES: Urgency[] = ["P1", "P2", "P3", "P4"];

function asUrgency(value: unknown): Urgency | null {
  return typeof value === "string" && (URGENCIES as string[]).includes(value)
    ? (value as Urgency)
    : null;
}

const MACHINE_SOURCES: MachineSource[] = [
  "customer_stated",
  "customer_chose_from_list",
  "photo",
  "inferred",
];

function asMachineSource(value: unknown): MachineSource | null {
  return typeof value === "string" && (MACHINE_SOURCES as string[]).includes(value)
    ? (value as MachineSource)
    : null;
}

interface MatchDecision {
  match: MachineMatch;
  /** Fed back to the model when its claim was not accepted. */
  warning: string | null;
  /** For the dispatcher, when code refused a confirmation. */
  note: string | null;
}

/**
 * How sure we are that this is the right machine - decided from the evidence
 * on the case, not from what the model says the evidence was.
 *
 * The model reports where it thinks the serial came from. That report is a
 * claim: "confirmed by the customer" is accepted only when the customer's own
 * words contain the serial, or when they are answering a question we asked
 * about which machine it is. Everything else lands on
 * "inferred_needs_confirmation", which is not a failure - it is a ticket the
 * dispatcher knows to check, instead of one that lies quietly.
 */
function decideMatch(
  state: CaseState,
  source: MachineSource | null,
  serial: string,
): MatchDecision {
  // Plain words: a dispatcher reads these notes with a customer on the
  // phone, and our internal names for things mean nothing there.
  const offeredAs: Record<string, string> = {
    photo: "read from a photo",
    customer_stated: "given by the customer",
    customer_chose_from_list: "chosen by the customer from a list",
    inferred: "an inference",
  };

  const unconfirmed = (why: string): MatchDecision => ({
    match: "inferred_needs_confirmation",
    warning: `Not confirmed: ${why} Ask the customer which machine it is; do not record it as confirmed.`,
    note:
      `The assistant offered ${serial} as ${offeredAs[source ?? "inferred"] ?? "an inference"}, ` +
      `but ${why} Recorded as not confirmed by the customer.`,
  });

  switch (source) {
    case "photo":
      // The photo has to be one on THIS case. A serial the model produced
      // from anywhere else is not a photo match whatever it is labelled.
      return serialReadFromPhoto(state, serial)
        ? { match: "matched_from_photo", warning: null, note: null }
        : unconfirmed("no photo on this case was read as that serial.");

    case "customer_stated":
      return serialStatedByCustomer(state, serial)
        ? { match: "confirmed_by_customer", warning: null, note: null }
        : unconfirmed("the customer never gave that serial.");

    case "customer_chose_from_list":
      // A choice is an answer, so there has to have been a question, and the
      // answer has to be one of the machines it was about.
      return state.machineChoicesOffered.some(
        (offered) => compactSerial(offered) === compactSerial(serial),
      )
        ? { match: "confirmed_by_customer", warning: null, note: null }
        : unconfirmed("the customer was not asked to choose between machines including that one.");

    default:
      return { match: "inferred_needs_confirmation", warning: null, note: null };
  }
}

/** Only the fields a customer-facing model is allowed to see about a machine. */
function describeMachine(machine: Machine): UnknownRecord {
  return {
    serial: machine.serial,
    type: machine.type,
    model: machine.model,
    location: machine.location_in_site,
    site_id: machine.site_id,
  };
}

/** Rule 5: the machine decides the site; a single-site customer needs no question. */
function resolveSite(state: CaseState, repo: Repo, machine: Machine | null): string | null {
  if (machine) return machine.site_id;
  if (state.facts.siteId) return state.facts.siteId;
  if (!state.verified || !state.customerId) return null;

  const customer = repo.customerById(state.customerId);
  const onlySite = customer?.sites.length === 1 ? customer.sites[0] : undefined;
  return onlySite?.site_id ?? null;
}

interface SerialOutcome {
  patch: FactPatch;
  note: string | null;
  /** Fed back to the model so it asks the customer rather than assuming. */
  warning: string | null;
}

/**
 * Rules 2 and 3. A serial we cannot tie to this sender is still recorded - the
 * dispatcher may recognise it - but it is never confirmed, and we never say
 * whose it is.
 */
function resolveSerial(state: CaseState, repo: Repo, rawSerial: string, source: MachineSource | null): SerialOutcome {
  const serial = normaliseSerial(rawSerial);

  if (!state.verified || !state.customerId) {
    return {
      patch: { serial, machineMatch: "inferred_needs_confirmation" },
      note: null,
      warning: "Serial recorded as stated. It cannot be checked for an unverified sender.",
    };
  }

  const machine = repo.findMachineBySerial(serial);
  if (!machine || !repo.machineBelongsToCustomer(machine, state.customerId)) {
    return {
      patch: { serial, machineMatch: "inferred_needs_confirmation" },
      note: machine
        ? `Sender quoted serial ${serial}, which is not on their account. Not confirmed to them.`
        : `Sender quoted serial ${serial}, which is not in the register.`,
      warning: "That serial is not on this account. Ask the customer to confirm the machine.",
    };
  }

  const decision = decideMatch(state, source, machine.serial);
  return {
    patch: {
      serial: machine.serial,
      machineMatch: decision.match,
      machineType: machine.type,
      siteId: machine.site_id,
    },
    note: decision.note,
    warning: decision.warning,
  };
}

/**
 * Translates the model's partial update into facts, checking what it claims.
 *
 * `internal` is what we refused and why. It goes to the run log, never onto
 * the case: a dispatcher reading "the assistant offered PAC-SF-3310 as chosen
 * by the customer from a list, but the customer was not asked" learns about
 * our machinery, and worse, that sentence stays on the ticket after the
 * customer has since confirmed the machine. What the machine's status is now
 * is said once, from machine_match, by the ticket.
 */
function applyUpdateCase(
  state: CaseState,
  repo: Repo,
  args: UnknownRecord,
): { state: CaseState; result: UnknownRecord; internal: string[] } {
  const update = args as CaseUpdate;
  const warnings: string[] = [];
  const internal: string[] = [];
  let next = state;

  const source = asMachineSource(update.machine_source);
  const rawSerial = asString(update.machine_serial);

  // "Please send someone quickly" is how urgent it is, not when they want us.
  // Recorded as a requested time it puts "jaldi" on the dispatcher's screen
  // and tells the customer their requested time was passed on - a slot
  // nobody can keep, because it was never a slot.
  const requestedRaw = asString(update.requested_time);
  const requestedTime = requestedRaw && namesATime(requestedRaw) ? requestedRaw : null;
  if (requestedRaw && !requestedTime) {
    warnings.push(
      `"${requestedRaw}" asks for speed, not a time. It is not a requested time: record it ` +
        `with urgency_suggested and urgency_reason instead.`,
    );
    next = addNote(
      next,
      "Customer asked for an urgent visit but gave no specific time.",
    );
  }

  const patch: FactPatch = {
    contactName: asString(update.stated_contact_name),
    companyStated: asString(update.stated_company),
    siteStated: asString(update.stated_site),
    machineDescription: asString(update.machine_description),
    symptoms: asStringArray(update.symptoms),
    errorCodes: asStringArray(update.error_codes),
    sinceWhen: asString(update.since_when),
    businessImpact: asString(update.business_impact),
    urgencySuggested: asUrgency(update.urgency_suggested),
    urgencyReason: asString(update.urgency_reason),
    requestedTimeVerbatim: requestedTime,
    safetyConcern: update.safety_concern === true,
  };

  // Everything but the machine first, so the serial is judged against what
  // this same call just told us about the equipment.
  next = applyFacts(next, patch);

  if (rawSerial) {
    const outcome = resolveSerial(next, repo, rawSerial, source);

    // Rule 4 of the machine policy, enforced here as well as in the engine:
    // "inferred" is only allowed when exactly one of their machines fits. A
    // customer with two cold rooms who has not said which is which does not
    // get one of them picked for them and written on the ticket.
    //
    // Only a serial the model admits it inferred is dropped. One it says it
    // read off a photo or heard from the customer stays on the case even when
    // that claim does not hold up: the string came from somewhere, and
    // decideMatch has already marked it unconfirmed and told the dispatcher
    // why. Dropping it would hide the model's mistake instead of showing it.
    const guessed = source === null || source === "inferred";
    if (guessed && candidateMachines(next, repo).length > 1) {
      warnings.push(
        "More than one of this customer's machines fits that description, and they have not " +
          "said which. The machine was not recorded. Ask them which one it is.",
      );
      internal.push(
        `Offered ${normaliseSerial(rawSerial)} without the customer naming it, and more than one of their machines fits. Not recorded.`,
      );
    } else {
      if (outcome.note) internal.push(outcome.note);
      if (outcome.warning) warnings.push(outcome.warning);
      next = applyFacts(next, outcome.patch);
    }
  }

  const machine = next.facts.serial ? repo.findMachineBySerial(next.facts.serial) : null;
  const confirmed =
    machine && next.customerId && repo.machineBelongsToCustomer(machine, next.customerId)
      ? machine
      : null;
  next = applyFacts(next, { siteId: resolveSite(next, repo, confirmed) });

  return {
    state: next,
    internal,
    result: {
      recorded: true,
      machine_confirmed: next.facts.machineMatch === "confirmed_by_customer" ||
        next.facts.machineMatch === "matched_from_photo",
      site_known: next.facts.siteId !== null,
      ...(warnings.length > 0 ? { warnings } : {}),
    },
  };
}

function runOne(
  state: CaseState,
  repo: Repo,
  call: ToolCall,
): { state: CaseState; result: unknown; internal?: string[] } {
  switch (call.name) {
    case "get_sender_profile": {
      if (!state.verified || !state.customerId) {
        return {
          state,
          result: {
            verified: false,
            reason: UNVERIFIED_REASON,
            instruction:
              "Reveal nothing from our records. Ask for their name, company, site location and a description or photo of the machine.",
          },
        };
      }
      const customer = repo.customerById(state.customerId);
      if (!customer) return { state, result: { verified: false, reason: UNVERIFIED_REASON } };

      return {
        state,
        result: {
          verified: true,
          contact_name: state.contactNameOnRecord,
          company: customer.name,
          sites: customer.sites.map((site) => ({
            site_id: site.site_id,
            name: site.name,
            area: site.area,
          })),
        },
      };
    }

    case "list_sender_machines": {
      if (!state.verified || !state.customerId) {
        return { state, result: { available: false, reason: UNVERIFIED_REASON, machines: [] } };
      }
      const machines = repo.listMachinesForCustomer(state.customerId);
      return {
        state,
        result: { available: true, machines: machines.map(describeMachine) },
      };
    }

    case "find_machine": {
      if (!state.verified || !state.customerId) {
        // Deliberately identical whether or not the serial exists.
        return { state, result: { found: false, reason: UNVERIFIED_REASON } };
      }
      const serial = asString((call.args as UnknownRecord).serial);
      if (!serial) return { state, result: { found: false, reason: "no serial given" } };

      const machine = repo.findMachineBySerial(serial);
      if (!machine || !repo.machineBelongsToCustomer(machine, state.customerId)) {
        return {
          state,
          internal: machine
            ? [`Serial ${normaliseSerial(serial)} was looked up and belongs to another customer. Nothing was revealed.`]
            : [],
          result: { found: false, reason: "no machine with that serial on this account" },
        };
      }
      return { state, result: { found: true, ...describeMachine(machine) } };
    }

    case "update_case": {
      const { state: next, result, internal } = applyUpdateCase(state, repo, call.args);
      return { state: next, result, internal };
    }

    default:
      return { state, result: { error: `Unknown tool: ${call.name}` } };
  }
}

export function runToolCalls(
  state: CaseState,
  calls: ToolCall[],
  repo: Repo,
  logger: RunLogger,
): ToolRunResult {
  let next = state;
  const results: ToolResult[] = [];

  for (const call of calls) {
    logger.log("tool_call", { caseId: state.caseId, name: call.name, args: call.args });
    const outcome = runOne(next, repo, call);
    next = outcome.state;
    logger.log("tool_result", { caseId: state.caseId, name: call.name, result: outcome.result });
    // Reviewable, and nowhere near the ticket.
    if (outcome.internal && outcome.internal.length > 0) {
      logger.log("tool_claim_refused", {
        caseId: state.caseId,
        name: call.name,
        refused: outcome.internal,
      });
    }
    results.push({ name: call.name, result: outcome.result });
  }

  return { state: next, results };
}

export const __testing = { decideMatch, resolveSerial, resolveSite, describeMachine };
