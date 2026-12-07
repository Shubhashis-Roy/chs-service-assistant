import fs from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Config } from "../src/core/shared/config.ts";
import { createNullLogger } from "../src/core/shared/logger.ts";
import { applyFacts, createCase, type CaseState } from "../src/core/partA/caseState.ts";
import { createQueue, type Queue } from "../src/core/partA/queue.ts";
import { createRepo, type Repo } from "../src/core/partA/repo.ts";
import {
  buildCodeOnlyTicket,
  buildTicket,
  computeMissingInfo,
  computeStatus,
  findDuplicate,
  validateTicket,
} from "../src/core/partA/ticket.ts";
import { fakeLlmClient, makeTmpDir, partAConfig, ticketDraft } from "./helpers/partA.ts";

const NOW = new Date("2026-12-07T09:30:00+04:00");

let tmp: string;
let config: Config;
let repo: Repo;
let queue: Queue;

beforeEach(() => {
  tmp = makeTmpDir("chs-ticket-");
  config = partAConfig(tmp);
  repo = createRepo(config);
  queue = createQueue(config);
});

afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

function completeCase(): CaseState {
  const sender = repo.findSenderByPhone("+971500000101");
  const base = createCase({
    caseId: "case-1",
    senderPhone: "+971500000101",
    verified: true,
    knownButNotAuthorised: false,
    customerId: sender.customer?.customer_id ?? null,
    contactNameOnRecord: sender.contact?.name ?? null,
    recordLanguage: "en",
    now: NOW,
  });

  return applyFacts(base, {
    siteId: "S-101",
    serial: "VRF-HD-4410",
    machineMatch: "confirmed_by_customer",
    machineType: "VRF outdoor unit",
    symptoms: ["treatment rooms getting hot"],
    errorCodes: ["E4"],
    businessImpact: "patients waiting",
    urgencySuggested: "P2",
    urgencyReason: "Equipment down with business impact.",
  });
}

function deps() {
  return { repo, queue, config, logger: createNullLogger() };
}

describe("missing_info and status are computed in code", () => {
  it("is empty and pending when everything is known", () => {
    const state = completeCase();
    expect(computeMissingInfo(state)).toEqual([]);
    expect(computeStatus(state, [])).toBe("pending_dispatcher_review");
  });

  it("lists what is missing and drops to needs_info", () => {
    const sparse = createCase({
      caseId: "case-2",
      senderPhone: "+971500009999",
      verified: false,
      knownButNotAuthorised: false,
      customerId: null,
      contactNameOnRecord: null,
      recordLanguage: null,
      now: NOW,
    });

    const missing = computeMissingInfo(sparse);
    expect(missing).toContain("contact name not provided");
    expect(missing).toContain("site not confirmed");
    expect(missing).toContain("machine not identified");
    expect(missing).toContain("symptom description missing");
    expect(computeStatus(sparse, missing)).toBe("needs_info");
  });

  it("escalates a safety case whatever else is missing", () => {
    const risky = applyFacts(completeCase(), { safetyConcern: true });
    expect(computeStatus(risky, ["anything"])).toBe("escalated_to_human_now");
  });
});

describe("schema validation", () => {
  it("accepts a full ticket", async () => {
    const llm = fakeLlmClient({ structured: () => ticketDraft({ urgency_suggested: "P2" }) });
    const built = await buildTicket(completeCase(), llm, deps());

    expect(built.aiUsed).toBe(true);
    expect(validateTicket(built.ticket, config).valid).toBe(true);
    expect(built.ticket.dispatcher_confirmation_required).toBe(true);
  });

  it("accepts a code-only needs_info ticket", () => {
    const ticket = buildCodeOnlyTicket(completeCase(), deps(), "AI unavailable.");
    expect(validateTicket(ticket, config).valid).toBe(true);
    expect(ticket.status).toBe("needs_info");
    expect(ticket.issue_summary_en).toContain("Automatic summary unavailable");
  });

  it("rejects a ticket whose status is not one of the three allowed values", () => {
    const ticket = buildCodeOnlyTicket(completeCase(), deps(), "AI unavailable.");
    const broken = { ...ticket, status: "sent" as unknown as typeof ticket.status };
    expect(validateTicket(broken, config).valid).toBe(false);
  });
});

describe("code overrides the model", () => {
  it("forces P1 and escalation on a safety case even if the model said P3", async () => {
    const risky = applyFacts(completeCase(), { safetyConcern: true });
    const llm = fakeLlmClient({ structured: () => ticketDraft({ urgency_suggested: "P3" }) });
    const built = await buildTicket(risky, llm, deps());

    expect(built.ticket.urgency_suggested).toBe("P1");
    expect(built.ticket.status).toBe("escalated_to_human_now");
    expect(built.ticket.safety_concern).toBe(true);
  });

  it("never takes identity from the model", async () => {
    const llm = fakeLlmClient({
      structured: () => ticketDraft({ notes_for_dispatcher: "Customer is C-9999." }),
    });
    const built = await buildTicket(completeCase(), llm, deps());

    expect(built.ticket.customer_id).toBe("C-1001");
    expect(built.ticket.customer_verified).toBe(true);
    expect(built.ticket.contact_phone).toBe("+971500000101");
  });

  it("falls back to a code-only ticket when the model's draft fails the schema", async () => {
    const llm = fakeLlmClient({
      structured: () => ticketDraft({ urgency_suggested: "URGENT" }),
    });
    const built = await buildTicket(completeCase(), llm, deps());

    expect(built.aiUsed).toBe(false);
    expect(validateTicket(built.ticket, config).valid).toBe(true);
  });

  it("falls back to a code-only ticket when the model is unavailable", async () => {
    const llm = fakeLlmClient({
      structured: () => {
        throw new Error("boom");
      },
    });
    const built = await buildTicket(completeCase(), llm, deps());

    expect(built.aiUsed).toBe(false);
    expect(built.ticket.status).toBe("needs_info");
  });
});

describe("contract level", () => {
  it("comes from the machine, for the dispatcher only", async () => {
    const llm = fakeLlmClient({ structured: () => ticketDraft() });
    const built = await buildTicket(completeCase(), llm, deps());
    expect(built.ticket.contract_level_on_record).toBe("AMC-8x5");
  });

  it("is null when the serial is not tied to this customer", async () => {
    const borrowed = applyFacts(completeCase(), {
      serial: "CR-MD-6602",
      machineMatch: "inferred_needs_confirmation",
    });
    const llm = fakeLlmClient({ structured: () => ticketDraft() });
    const built = await buildTicket(borrowed, llm, deps());
    expect(built.ticket.contract_level_on_record).toBeNull();
  });
});

describe("duplicates", () => {
  it("flags the same customer and the same machine as a duplicate", () => {
    const sender = repo.findSenderByPhone("+971500000103");
    const state = applyFacts(
      createCase({
        caseId: "case-dup",
        senderPhone: "+971500000103",
        verified: true,
        knownButNotAuthorised: false,
        customerId: sender.customer?.customer_id ?? null,
        contactNameOnRecord: null,
        recordLanguage: "en",
        now: NOW,
      }),
      { serial: "cr md 6602" },
    );

    expect(findDuplicate(state, repo, queue)).toBe("TCK-24071");
  });

  it("does not flag the same customer with a different machine", () => {
    const sender = repo.findSenderByPhone("+971500000103");
    const state = applyFacts(
      createCase({
        caseId: "case-other",
        senderPhone: "+971500000103",
        verified: true,
        knownButNotAuthorised: false,
        customerId: sender.customer?.customer_id ?? null,
        contactNameOnRecord: null,
        recordLanguage: "en",
        now: NOW,
      }),
      { serial: "CR-MD-6603" },
    );

    expect(findDuplicate(state, repo, queue)).toBeNull();
  });
});

describe("queue", () => {
  it("keeps one ticket id per case when the ticket is revised", async () => {
    const llm = fakeLlmClient({ structured: () => ticketDraft() });
    const first = await buildTicket(completeCase(), llm, deps());
    const envelope = queue.upsert("case-1", first.ticket, NOW);

    const second = await buildTicket(completeCase(), llm, deps());
    const again = queue.upsert("case-1", second.ticket, NOW);

    expect(again.ticket_id).toBe(envelope.ticket_id);
    expect(queue.list()).toHaveLength(1);
  });

  it("numbers tickets in order", () => {
    const ticket = buildCodeOnlyTicket(completeCase(), deps(), "AI unavailable.");
    expect(queue.upsert("case-a", ticket, NOW).ticket_id).toBe("CHS-0001");
    expect(queue.upsert("case-b", ticket, NOW).ticket_id).toBe("CHS-0002");
  });
});
