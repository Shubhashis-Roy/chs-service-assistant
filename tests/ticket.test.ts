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
  isEnglishOnly,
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
    // An unverified sender is asked to describe the machine, not to produce
    // a serial we could never check against the register anyway.
    expect(missing).toContain("machine not described (type and location)");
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
      // The urgency now comes from the case, so a bad level there changes
      // nothing; this is a field only the model fills.
      structured: () => ticketDraft({ issue_summary_en: 42 }),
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

describe("the ticket is English, whatever language the customer wrote in", () => {
  const URDU_SYMPTOM = "کمپریسر بند ہو گیا ہے";

  it("asks once, then takes the rewrite when it is English", async () => {
    const llm = fakeLlmClient({
      structured: (_options: unknown, call: number) =>
        call === 0
          ? ticketDraft({ symptoms: [URDU_SYMPTOM] })
          : ticketDraft({ symptoms: ["compressor has stopped"] }),
    });
    const built = await buildTicket(completeCase(), llm, deps());

    expect(llm.structuredCalls).toBe(2);
    expect(built.ticket.symptoms).toEqual(["compressor has stopped"]);
    expect(built.aiUsed).toBe(true);
  });

  it("drops what is still not English, and says so", async () => {
    const llm = fakeLlmClient({
      // Twice in a row, as it did on the live run.
      structured: () =>
        ticketDraft({
          symptoms: [URDU_SYMPTOM, "production stopped"],
          issue_summary_en: "کمپریسر بند ہے، پروڈکشن رکی ہوئی ہے۔",
        }),
    });
    const built = await buildTicket(completeCase(), llm, deps());

    expect(llm.structuredCalls).toBe(2);
    expect(built.ticket.symptoms).toEqual(["production stopped"]);
    expect(built.ticket.notes_for_dispatcher).toContain(
      "Some symptoms are only in the original language",
    );
    // Nothing is translated here: an unusable summary is replaced, not guessed.
    expect(built.ticket.issue_summary_en).toBe(
      "Automatic summary was not returned in English; see original messages.",
    );
    expect(validateTicket(built.ticket, config).valid).toBe(true);
  });

  it("leaves the customer's own words alone where they belong", async () => {
    const asked = applyFacts(completeCase(), {
      requestedTimeVerbatim: "آج دوپہر تین بجے تک",
    });
    const llm = fakeLlmClient({
      structured: () =>
        ticketDraft({
          symptoms: ["compressor has stopped"],
          notes_for_dispatcher: 'Customer asked for "آج دوپہر تین بجے تک".',
        }),
    });
    const built = await buildTicket(asked, llm, deps());

    // One call: quoting the requested time is not a language failure.
    expect(llm.structuredCalls).toBe(1);
    expect(built.ticket.customer_requested_time).toBe("آج دوپہر تین بجے تک");
    expect(built.ticket.notes_for_dispatcher).toContain("آج دوپہر تین بجے تک");
  });

  it("drops a symptom the conversation recorded in the wrong language", async () => {
    // The ticket model is never involved: this one came off update_case.
    const urduCase = applyFacts(completeCase(), { symptoms: [URDU_SYMPTOM] });
    const llm = fakeLlmClient({ structured: () => ticketDraft({ symptoms: [] }) });
    const built = await buildTicket(urduCase, llm, deps());

    expect(built.ticket.symptoms).not.toContain(URDU_SYMPTOM);
    expect(built.ticket.symptoms.every((item) => isEnglishOnly(item))).toBe(true);
    expect(built.ticket.notes_for_dispatcher).toContain(
      "Some symptoms are only in the original language",
    );
  });
});

describe("what the ticket model is told is still open", () => {
  it("gets the desk's own missing_info, so it cannot invent one", async () => {
    const prompts: string[] = [];
    const unsure = applyFacts(completeCase(), { machineMatch: "inferred_needs_confirmation" });
    const llm = fakeLlmClient({
      structured: (options: { prompt?: string }) => {
        prompts.push(options.prompt ?? "");
        return ticketDraft();
      },
    });
    await buildTicket(unsure, llm, deps());

    const summary = prompts[0] ?? "";
    expect(summary).toContain("machine serial not confirmed");
    // The site is settled on this case, and the model is told so plainly:
    // left to guess, it wrote "the machine and site need to be verified" on
    // a ticket whose site_id was filled in.
    expect(summary).toContain('"site_known": true');
    expect(summary).not.toContain("site not confirmed");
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
      { serial: "cr md 6602", machineMatch: "confirmed_by_customer" },
    );

    expect(findDuplicate(state, repo, queue)).toBe("TCK-24071");
  });

  it("does not flag one when the machine was only inferred", () => {
    // A duplicate warning on a guessed machine is worse than none: the
    // dispatcher closes a second, real fault as "already raised".
    const sender = repo.findSenderByPhone("+971500000103");
    const guessed = applyFacts(
      createCase({
        caseId: "case-guess",
        senderPhone: "+971500000103",
        verified: true,
        knownButNotAuthorised: false,
        customerId: sender.customer?.customer_id ?? null,
        contactNameOnRecord: null,
        recordLanguage: "en",
        now: NOW,
      }),
      { serial: "CR-MD-6602", machineMatch: "inferred_needs_confirmation" },
    );

    expect(findDuplicate(guessed, repo, queue)).toBeNull();
  });

  it("puts the match in the ticket's own duplicate_of field", async () => {
    // The dispatcher's Duplicate column reads this field, not the notes.
    const sender = repo.findSenderByPhone("+971500000103");
    const state = applyFacts(
      createCase({
        caseId: "case-dup-field",
        senderPhone: "+971500000103",
        verified: true,
        knownButNotAuthorised: false,
        customerId: sender.customer?.customer_id ?? null,
        contactNameOnRecord: null,
        recordLanguage: "en",
        now: NOW,
      }),
      {
        serial: "CR-MD-6602",
        machineMatch: "confirmed_by_customer",
        symptoms: ["not cooling"],
        urgencySuggested: "P2",
        urgencyReason: "Stock at risk.",
      },
    );

    const llm = fakeLlmClient({ structured: () => ticketDraft() });
    const built = await buildTicket(state, llm, deps());

    expect(built.ticket.duplicate_of).toBe("TCK-24071");
    expect(validateTicket(built.ticket, config).valid).toBe(true);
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
