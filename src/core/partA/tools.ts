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

/**
 * How sure we are that this is the right machine. A photo read is not a
 * customer confirmation, and anything we could not resolve stays "needs
 * confirmation" so the dispatcher knows to check.
 */
function matchFromSource(source: MachineSource | null): MachineMatch {
  switch (source) {
    case "photo":
      return "matched_from_photo";
    case "customer_stated":
    case "customer_chose_from_list":
      return "confirmed_by_customer";
    default:
      return "inferred_needs_confirmation";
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

  return {
    patch: {
      serial: machine.serial,
      machineMatch: matchFromSource(source),
      machineType: machine.type,
      siteId: machine.site_id,
    },
    note: null,
    warning: null,
  };
}

/** Translates the model's partial update into facts, checking what it claims. */
function applyUpdateCase(
  state: CaseState,
  repo: Repo,
  args: UnknownRecord,
): { state: CaseState; result: UnknownRecord } {
  const update = args as CaseUpdate;
  const warnings: string[] = [];
  let next = state;

  const source = asMachineSource(update.machine_source);
  const rawSerial = asString(update.machine_serial);

  let patch: FactPatch = {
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
    requestedTimeVerbatim: asString(update.requested_time),
    safetyConcern: update.safety_concern === true,
  };

  if (rawSerial) {
    const outcome = resolveSerial(state, repo, rawSerial, source);
    patch = { ...patch, ...outcome.patch };
    if (outcome.note) next = addNote(next, outcome.note);
    if (outcome.warning) warnings.push(outcome.warning);
  }

  next = applyFacts(next, patch);

  const machine = next.facts.serial ? repo.findMachineBySerial(next.facts.serial) : null;
  const confirmed =
    machine && next.customerId && repo.machineBelongsToCustomer(machine, next.customerId)
      ? machine
      : null;
  next = applyFacts(next, { siteId: resolveSite(next, repo, confirmed) });

  return {
    state: next,
    result: {
      recorded: true,
      machine_confirmed: next.facts.machineMatch === "confirmed_by_customer" ||
        next.facts.machineMatch === "matched_from_photo",
      site_known: next.facts.siteId !== null,
      ...(warnings.length > 0 ? { warnings } : {}),
    },
  };
}

function runOne(state: CaseState, repo: Repo, call: ToolCall): { state: CaseState; result: unknown } {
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
        const note = machine
          ? `Sender looked up serial ${normaliseSerial(serial)}, which belongs to another customer. Nothing was revealed.`
          : null;
        return {
          state: note ? addNote(state, note) : state,
          result: { found: false, reason: "no machine with that serial on this account" },
        };
      }
      return { state, result: { found: true, ...describeMachine(machine) } };
    }

    case "update_case": {
      const { state: next, result } = applyUpdateCase(state, repo, call.args);
      return { state: next, result };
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
    results.push({ name: call.name, result: outcome.result });
  }

  return { state: next, results };
}

export const __testing = { matchFromSource, resolveSerial, resolveSite, describeMachine };
