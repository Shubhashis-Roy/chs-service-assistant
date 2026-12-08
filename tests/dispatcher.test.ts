import fs from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Config } from "../src/core/shared/config.ts";
import { createNullLogger } from "../src/core/shared/logger.ts";
import { applyFacts, createCase, createCaseStore, type CaseStore } from "../src/core/partA/caseState.ts";
import {
  approveVisit,
  confirmationEnglish,
  DispatcherError,
  friendlySlot,
  rejectTicket,
  sortQueueForDispatcher,
  translationIsFaithful,
  type DispatcherDeps,
} from "../src/core/partA/dispatcher.ts";
import { createOutbox, type Outbox } from "../src/core/partA/outbox.ts";
import { createQueue, type Queue, type TicketEnvelope } from "../src/core/partA/queue.ts";
import { createRepo, type Repo } from "../src/core/partA/repo.ts";
import { buildCodeOnlyTicket, type Ticket } from "../src/core/partA/ticket.ts";
import { fakeLlmClient, makeTmpDir, partAConfig } from "./helpers/partA.ts";

const NOW = new Date("2026-12-07T09:30:00+04:00");
const SLOT = { date: "2026-12-08", windowFrom: "10:00", windowTo: "12:00" };

let tmp: string;
let config: Config;
let repo: Repo;
let queue: Queue;
let outbox: Outbox;
let caseStore: CaseStore;

beforeEach(() => {
  tmp = makeTmpDir("chs-dispatcher-");
  config = partAConfig(tmp);
  repo = createRepo(config);
  queue = createQueue(config);
  outbox = createOutbox(config);
  caseStore = createCaseStore(config);
});

afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

/** Puts a ready-to-approve ticket in the queue and returns its id. */
function queueTicket(options: { verified: boolean; language: string; caseId: string }): {
  ticketId: string;
  ticket: Ticket;
} {
  const base = createCase({
    caseId: options.caseId,
    senderPhone: options.verified ? "+971500000101" : "+971500009999",
    verified: options.verified,
    knownButNotAuthorised: false,
    customerId: options.verified ? "C-1001" : null,
    contactNameOnRecord: options.verified ? "Dr. Sara Haddad" : null,
    recordLanguage: options.language,
    now: NOW,
  });

  let state = applyFacts(base, {
    contactName: "Someone",
    companyStated: "Some company",
    siteId: "S-101",
    siteStated: "JLT",
    serial: "VRF-HD-4410",
    machineMatch: "confirmed_by_customer",
    machineType: "VRF outdoor unit",
    symptoms: ["not cooling"],
    businessImpact: "patients waiting",
    urgencySuggested: "P2",
    urgencyReason: "Equipment down.",
  });
  state = { ...state, replyLanguage: options.language };
  caseStore.save(state, NOW);

  const ticket = buildCodeOnlyTicket(state, { repo, queue, config, logger: createNullLogger() }, "");
  // The code-only builder always marks a summary as missing; this ticket is
  // otherwise complete, so put it in the state a dispatcher may act on.
  const ready: Ticket = {
    ...ticket,
    missing_info: [],
    status: "pending_dispatcher_review",
    issue_summary_en: "Reception AC not cooling.",
  };

  return { ticketId: queue.upsert(options.caseId, ready, NOW).ticket_id, ticket: ready };
}

function deps(overrides: Partial<DispatcherDeps> = {}): Partial<DispatcherDeps> {
  return {
    config,
    queue,
    outbox,
    caseStore,
    logger: createNullLogger(),
    now: () => NOW,
    llm: fakeLlmClient(),
    ...overrides,
  };
}

describe("translationIsFaithful", () => {
  it("accepts a translation that kept the reference and the digits", () => {
    const text = "زيارتكم لتذكرة CHS-0001 مؤكدة في 2026-12-08 10:00-12:00.";
    expect(translationIsFaithful(text, "CHS-0001", "2026-12-08 10:00-12:00")).toBe(true);
  });

  it("accepts Arabic-Indic digits, because they are the same number", () => {
    const arabic = "زيارتكم لتذكرة CHS-0001 مؤكدة في ٢٠٢٦-١٢-٠٨ ١٠:٠٠-١٢:٠٠.";
    expect(translationIsFaithful(arabic, "CHS-0001", "2026-12-08 10:00-12:00")).toBe(true);
  });

  it("rejects a translation that lost a digit", () => {
    const wrong = "زيارتكم لتذكرة CHS-0001 مؤكدة في 2026-12-08 1:00-12:00.";
    expect(translationIsFaithful(wrong, "CHS-0001", "2026-12-08 10:00-12:00")).toBe(false);
  });

  it("rejects a translation that dropped the ticket reference", () => {
    expect(translationIsFaithful("مؤكدة في 2026-12-08 10:00-12:00.", "CHS-0001", "2026-12-08 10:00-12:00")).toBe(
      false,
    );
  });

  it("rejects a translation that added a price promise", () => {
    const text = "Ticket CHS-0001 confirmed for 2026-12-08 10:00-12:00. This visit is free of charge.";
    expect(translationIsFaithful(text, "CHS-0001", "2026-12-08 10:00-12:00")).toBe(false);
  });
});

describe("approveVisit", () => {
  it("sends the confirmation and records who approved it", async () => {
    const { ticketId } = queueTicket({ verified: true, language: "en", caseId: "case-en" });

    const result = await approveVisit(
      ticketId,
      { ...SLOT, dispatcherName: "Dispatcher One" },
      deps(),
    );

    expect(result.envelope.dispatcher_state).toBe("approved");
    expect(result.envelope.confirmed_visit).toBe("2026-12-08 10:00-12:00");
    expect(result.envelope.dispatcher_name).toBe("Dispatcher One");
    expect(result.message).toBe(confirmationEnglish(ticketId, friendlySlot(SLOT)));

    const sent = outbox.read();
    expect(sent).toHaveLength(1);
    expect(sent[0]?.source).toBe("dispatcher");
    expect(sent[0]?.ticket_id).toBe(ticketId);
  });

  it("uses the translation when it survives the check", async () => {
    const { ticketId } = queueTicket({ verified: true, language: "ar", caseId: "case-ar" });
    const llm = fakeLlmClient({
      structured: () => ({
        message: "زيارتكم لتذكرة CHS-0001 مؤكدة في 2026-12-08 10:00-12:00. سنخبركم بأي تغيير.",
      }),
    });

    const result = await approveVisit(
      ticketId,
      { ...SLOT, dispatcherName: "Dispatcher One" },
      deps({ llm }),
    );

    expect(result.usedEnglishFallback).toBe(false);
    expect(result.language).toBe("ar");
  });

  it("falls back to English when a digit is lost in translation", async () => {
    const { ticketId } = queueTicket({ verified: true, language: "ar", caseId: "case-ar-bad" });
    const llm = fakeLlmClient({
      structured: () => ({ message: "زيارتكم مؤكدة في 2026-12-08 1:00-12:00." }),
    });

    const result = await approveVisit(
      ticketId,
      { ...SLOT, dispatcherName: "Dispatcher One" },
      deps({ llm }),
    );

    expect(result.usedEnglishFallback).toBe(true);
    expect(result.language).toBe("en");
    expect(result.message).toContain("Tuesday 8 December 2026, 10:00-12:00 (Dubai time)");
  });

  it("falls back to English when the model is unavailable", async () => {
    const { ticketId } = queueTicket({ verified: true, language: "hi", caseId: "case-hi" });
    const llm = fakeLlmClient({
      structured: () => {
        throw new Error("model down");
      },
    });

    const result = await approveVisit(
      ticketId,
      { ...SLOT, dispatcherName: "Dispatcher One" },
      deps({ llm }),
    );

    expect(result.usedEnglishFallback).toBe(true);
    expect(result.message).toContain(ticketId);
  });

  it("refuses an unverified customer until someone has called them back", async () => {
    const { ticketId } = queueTicket({ verified: false, language: "en", caseId: "case-unver" });

    await expect(
      approveVisit(ticketId, { ...SLOT, dispatcherName: "Dispatcher One" }, deps()),
    ).rejects.toBeInstanceOf(DispatcherError);

    const result = await approveVisit(
      ticketId,
      { ...SLOT, dispatcherName: "Dispatcher One", calledBackToVerify: true },
      deps(),
    );
    expect(result.envelope.dispatcher_state).toBe("approved");
    expect(result.envelope.ticket.notes_for_dispatcher).toContain("call-back");
  });

  it("refuses a ticket that is still missing information", async () => {
    const base = queueTicket({ verified: true, language: "en", caseId: "case-incomplete" });
    const envelope = queue.findByTicketId(base.ticketId);
    queue.replace({
      ...envelope!,
      ticket: { ...envelope!.ticket, status: "needs_info", missing_info: ["machine not identified"] },
    });

    await expect(
      approveVisit(base.ticketId, { ...SLOT, dispatcherName: "Dispatcher One" }, deps()),
    ).rejects.toThrow(/missing information/);
  });

  it("refuses to approve the same ticket twice, and sends nothing the second time", async () => {
    const { ticketId } = queueTicket({ verified: true, language: "en", caseId: "case-twice" });
    await approveVisit(ticketId, { ...SLOT, dispatcherName: "Dispatcher One" }, deps());

    const afterFirst = outbox.read().length;

    await expect(
      approveVisit(ticketId, { ...SLOT, dispatcherName: "Dispatcher Two" }, deps()),
    ).rejects.toThrow(/already confirmed for .* by Dispatcher One/);

    // The customer must not receive a second confirmation for one visit.
    expect(outbox.read()).toHaveLength(afterFirst);

    const envelope = queue.findByTicketId(ticketId);
    expect(envelope?.dispatcher_name).toBe("Dispatcher One");
  });

  it("writes the date in words, in Dubai time", async () => {
    const { ticketId } = queueTicket({ verified: true, language: "en", caseId: "case-friendly" });

    const result = await approveVisit(
      ticketId,
      { date: "2026-12-09", windowFrom: "10:00", windowTo: "12:00", dispatcherName: "Dispatcher One" },
      deps(),
    );

    expect(result.message).toBe(
      `Your service visit for ticket ${ticketId} is confirmed for ` +
        `Wednesday 9 December 2026, 10:00-12:00 (Dubai time). ` +
        `Our team will contact you if anything changes.`,
    );
    // The stored value stays machine-readable; only the customer text changed.
    expect(result.envelope.confirmed_visit).toBe("2026-12-09 10:00-12:00");
  });

  it("keeps a translation that renames the weekday but keeps every digit", () => {
    const readable = friendlySlot({ date: "2026-12-09", windowFrom: "10:00", windowTo: "12:00" });

    const arabic = "\u0632\u064A\u0627\u0631\u0629 CHS-0001 \u0645\u0624\u0643\u062F\u0629 \u064A\u0648\u0645 \u0627\u0644\u0623\u0631\u0628\u0639\u0627\u0621 9 \u062F\u064A\u0633\u0645\u0628\u0631 2026\u060C 10:00-12:00 (\u0628\u062A\u0648\u0642\u064A\u062A \u062F\u0628\u064A).";
    expect(translationIsFaithful(arabic, "CHS-0001", readable)).toBe(true);

    // The same message with the day number dropped is not the same message.
    const missingDay = arabic.replace(" 9 ", " ");
    expect(translationIsFaithful(missingDay, "CHS-0001", readable)).toBe(false);
  });

  it("requires a dispatcher name, so a confirmation always has an owner", async () => {
    const { ticketId } = queueTicket({ verified: true, language: "en", caseId: "case-noname" });
    await expect(
      approveVisit(ticketId, { ...SLOT, dispatcherName: "  " }, deps()),
    ).rejects.toThrow(/dispatcher name/);
  });
});

describe("rejectTicket", () => {
  it("records the reason and sends the customer nothing", () => {
    const { ticketId } = queueTicket({ verified: true, language: "en", caseId: "case-reject" });
    const rejected = rejectTicket(ticketId, "Duplicate of an existing visit", deps());

    expect(rejected.dispatcher_state).toBe("rejected");
    expect(rejected.rejected_reason).toBe("Duplicate of an existing visit");
    expect(outbox.read()).toHaveLength(0);
  });

  it("needs a reason", () => {
    const { ticketId } = queueTicket({ verified: true, language: "en", caseId: "case-noreason" });
    expect(() => rejectTicket(ticketId, "   ", deps())).toThrow(/reason/);
  });
});

describe("the order the dispatcher works in", () => {
  function envelope(
    ticketId: string,
    createdAt: string,
    ticket: Partial<Ticket>,
  ): TicketEnvelope {
    const base = buildCodeOnlyTicket(
      applyFacts(
        createCase({
          caseId: "case-order",
          senderPhone: "+971500000101",
          verified: true,
          knownButNotAuthorised: false,
          customerId: "C-1001",
          contactNameOnRecord: "Dr. Sara Haddad",
          recordLanguage: "en",
          now: NOW,
        }),
        { symptoms: ["not cooling"] },
      ),
      { repo, queue, config, logger: createNullLogger() },
      "order test",
    );
    return {
      ticket_id: ticketId,
      case_id: `case-${ticketId}`,
      created_at: createdAt,
      updated_at: createdAt,
      dispatcher_state: "pending",
      confirmed_visit: null,
      dispatcher_name: null,
      rejected_reason: null,
      ticket: { ...base, ...ticket },
    };
  }

  it("puts safety first, then urgency, then the newest of equals", () => {
    const sorted = sortQueueForDispatcher([
      envelope("CHS-0001", "2026-12-07T09:00:00Z", { urgency_suggested: "P3" }),
      envelope("CHS-0002", "2026-12-07T10:00:00Z", { urgency_suggested: "P1" }),
      envelope("CHS-0003", "2026-12-07T11:00:00Z", { urgency_suggested: "P3" }),
      envelope("CHS-0004", "2026-12-07T08:00:00Z", {
        urgency_suggested: "P4",
        status: "escalated_to_human_now",
      }),
      envelope("CHS-0005", "2026-12-07T12:00:00Z", { urgency_suggested: "P1" }),
    ]);

    expect(sorted.map((item) => item.ticket_id)).toEqual([
      // Escalated, however old and whatever its level.
      "CHS-0004",
      // Then P1, newest of the two first.
      "CHS-0005",
      "CHS-0002",
      // Then P3, newest first again.
      "CHS-0003",
      "CHS-0001",
    ]);
  });
});
