import fs from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Config } from "../src/core/shared/config.ts";
import { createNullLogger } from "../src/core/shared/logger.ts";
import {
  applyFacts,
  createCase,
  createCaseStore,
  type CaseStore,
} from "../src/core/partA/caseState.ts";
import { buildCustomerPanel } from "../src/core/partA/dispatcherView.ts";
import { createQueue, type Queue } from "../src/core/partA/queue.ts";
import { createRepo, type Repo } from "../src/core/partA/repo.ts";
import { buildCodeOnlyTicket } from "../src/core/partA/ticket.ts";
import { makeTmpDir, partAConfig } from "./helpers/partA.ts";

/**
 * The panel is the dispatcher's own view of who they are about to phone. It
 * must read the register for a verified sender and must NOT dress up an
 * unverified sender's claims as records.
 */

const NOW = new Date("2026-12-07T09:30:00+04:00");

let tmp: string;
let config: Config;
let repo: Repo;
let queue: Queue;
let caseStore: CaseStore;

beforeEach(() => {
  tmp = makeTmpDir("chs-panel-");
  config = partAConfig(tmp);
  repo = createRepo(config);
  queue = createQueue(config);
  caseStore = createCaseStore(config);
});

afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

function queued(phone: string, facts: Parameters<typeof applyFacts>[1], caseId = "case-panel") {
  const sender = repo.findSenderByPhone(phone);
  let state = createCase({
    caseId,
    senderPhone: phone,
    verified: sender.verified,
    knownButNotAuthorised: sender.knownButNotAuthorised,
    customerId: sender.customer?.customer_id ?? null,
    contactNameOnRecord: sender.contact?.name ?? null,
    recordLanguage: sender.customer?.language_preference ?? null,
    now: NOW,
  });
  state = applyFacts(state, facts);
  state = caseStore.save(state, NOW);

  const ticket = buildCodeOnlyTicket(
    state,
    { repo, queue, config, logger: createNullLogger() },
    "test",
  );
  return queue.upsert(caseId, ticket, NOW);
}

describe("the dispatcher's customer panel", () => {
  it("fills in the register for a verified sender", () => {
    const envelope = queued("+971500000101", {
      serial: "VRF-HD-4410",
      machineMatch: "confirmed_by_customer",
      siteId: "S-1001-1",
      symptoms: ["not cooling"],
    });

    const panel = buildCustomerPanel(envelope, { repo, caseStore, config });

    expect(panel.verified).toBe(true);
    expect(panel.company).toBe("Harbourview Dental Clinic");
    expect(panel.customer_id).toBe("C-1001");
    expect(panel.contact_name).toBeTruthy();
    expect(panel.contact_role).toBeTruthy();
    expect(panel.phone).toBe("+971500000101");
    expect(panel.site?.name).toBeTruthy();
    expect(panel.site?.area).toBeTruthy();
    expect(panel.machine?.model).toBeTruthy();
    expect(panel.machine?.type).toBeTruthy();
    expect(panel.machine?.location_in_site).toBeTruthy();
  });

  it("finds the site from the matched machine when the conversation never named one", () => {
    const envelope = queued("+971500000101", {
      serial: "VRF-HD-4410",
      machineMatch: "confirmed_by_customer",
      symptoms: ["not cooling"],
    });

    const panel = buildCustomerPanel(envelope, { repo, caseStore, config });
    expect(panel.site?.site_id).toBeTruthy();
  });

  it("shows an unverified sender's words as claims, with no record attached", () => {
    const envelope = queued("+971500009999", {
      contactName: "Sam",
      companyStated: "Some Cafe",
      siteStated: "Marina",
      symptoms: ["not cooling"],
    });

    const panel = buildCustomerPanel(envelope, { repo, caseStore, config });

    expect(panel.verified).toBe(false);
    expect(panel.company).toBeNull();
    expect(panel.customer_id).toBeNull();
    expect(panel.site).toBeNull();
    expect(panel.machine).toBeNull();
    expect(panel.stated_name).toBe("Sam");
    expect(panel.stated_company).toBe("Some Cafe");
    expect(panel.stated_site).toBe("Marina");
  });

  it("does not attach a machine that belongs to somebody else", () => {
    // A serial read off a photo, from another customer's register entry.
    const envelope = queued("+971500000101", {
      serial: "CR-MD-6602",
      machineMatch: "matched_from_photo",
      symptoms: ["not cooling"],
    });

    const panel = buildCustomerPanel(envelope, { repo, caseStore, config });
    expect(panel.machine).toBeNull();
  });
});

describe("the ticket a verified sender produces", () => {
  it("always has a contact name and a contact phone", () => {
    const envelope = queued("+971500000101", { symptoms: ["not cooling"] });

    expect(envelope.ticket.customer_verified).toBe(true);
    expect(envelope.ticket.contact_name).toBeTruthy();
    expect(envelope.ticket.contact_phone).toBe("+971500000101");
  });
});
