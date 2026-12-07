import path from "node:path";
import { describe, expect, it } from "vitest";
import { createNullLogger } from "../src/core/shared/logger.ts";
import type { ToolCall } from "../src/core/shared/provider.ts";
import { createCase, type CaseState } from "../src/core/partA/caseState.ts";
import { createRepo, type Repo } from "../src/core/partA/repo.ts";
import { runToolCalls } from "../src/core/partA/tools.ts";
import { testConfig } from "./helpers/fakes.ts";

const NOW = new Date("2026-12-07T09:30:00+04:00");

function repo(): Repo {
  const config = testConfig();
  config.paths = { ...config.paths, sampleData: path.join(process.cwd(), "sample_data") };
  return createRepo(config);
}

function caseFor(phone: string, live: Repo): CaseState {
  const sender = live.findSenderByPhone(phone);
  return createCase({
    caseId: "case-test",
    senderPhone: phone,
    verified: sender.verified,
    knownButNotAuthorised: sender.knownButNotAuthorised,
    customerId: sender.customer?.customer_id ?? null,
    contactNameOnRecord: sender.contact?.name ?? null,
    recordLanguage: sender.customer?.language_preference ?? null,
    now: NOW,
  });
}

function run(state: CaseState, live: Repo, calls: ToolCall[]) {
  return runToolCalls(state, calls, live, createNullLogger());
}

/** Walks a result object and returns every key and string value it contains. */
function flatten(value: unknown, into: string[] = []): string[] {
  if (typeof value === "string") into.push(value);
  else if (Array.isArray(value)) for (const item of value) flatten(item, into);
  else if (value && typeof value === "object") {
    for (const [key, nested] of Object.entries(value)) {
      into.push(key);
      flatten(nested, into);
    }
  }
  return into;
}

describe("get_sender_profile", () => {
  it("returns the company and sites for a verified sender", () => {
    const live = repo();
    const { results } = run(caseFor("+971500000103", live), live, [
      { name: "get_sender_profile", args: {} },
    ]);
    const profile = results[0]?.result as Record<string, unknown>;

    expect(profile.verified).toBe(true);
    expect(profile.company).toBe("Meridian Logistics FZE");
    expect(Array.isArray(profile.sites)).toBe(true);
  });

  it("reveals nothing for an unknown number", () => {
    const live = repo();
    const { results } = run(caseFor("+971500009999", live), live, [
      { name: "get_sender_profile", args: {} },
    ]);
    const profile = results[0]?.result as Record<string, unknown>;

    expect(profile.verified).toBe(false);
    expect(profile.company).toBeUndefined();
    expect(profile.sites).toBeUndefined();
    expect(profile.contact_name).toBeUndefined();
  });
});

describe("list_sender_machines", () => {
  it("lists every machine a multi-machine customer has", () => {
    const live = repo();
    const { results } = run(caseFor("+971500000105", live), live, [
      { name: "list_sender_machines", args: {} },
    ]);
    const listed = results[0]?.result as { available: boolean; machines: unknown[] };

    expect(listed.available).toBe(true);
    expect(listed.machines.length).toBeGreaterThan(1);
  });

  it("returns an empty list for an unverified sender", () => {
    const live = repo();
    const { results } = run(caseFor("+971500009999", live), live, [
      { name: "list_sender_machines", args: {} },
    ]);
    expect(results[0]?.result).toEqual({
      available: false,
      reason: "sender not verified",
      machines: [],
    });
  });
});

describe("find_machine", () => {
  it("finds the sender's own machine", () => {
    const live = repo();
    const { results } = run(caseFor("+971500000101", live), live, [
      { name: "find_machine", args: { serial: "vrf hd 4410" } },
    ]);
    expect(results[0]?.result).toMatchObject({ found: true, serial: "VRF-HD-4410" });
  });

  it("says nothing different for another customer's serial than for one that does not exist", () => {
    const live = repo();
    const other = run(caseFor("+971500000101", live), live, [
      { name: "find_machine", args: { serial: "CR-MD-6602" } },
    ]);
    const missing = run(caseFor("+971500000101", live), live, [
      { name: "find_machine", args: { serial: "ZZZ-00-0000" } },
    ]);

    expect(other.results[0]?.result).toEqual(missing.results[0]?.result);
    expect(other.results[0]?.result).toEqual({
      found: false,
      reason: "no machine with that serial on this account",
    });
    // The dispatcher still gets told, because the customer does not.
    expect(other.state.notes.join(" ")).toContain("another customer");
  });

  it("tells an unverified sender nothing about any serial", () => {
    const live = repo();
    const real = run(caseFor("+971500009999", live), live, [
      { name: "find_machine", args: { serial: "VRF-HD-4410" } },
    ]);
    const fake = run(caseFor("+971500009999", live), live, [
      { name: "find_machine", args: { serial: "ZZZ-00-0000" } },
    ]);

    expect(real.results[0]?.result).toEqual({ found: false, reason: "sender not verified" });
    expect(real.results[0]?.result).toEqual(fake.results[0]?.result);
  });
});

describe("update_case", () => {
  it("confirms a serial that belongs to the sender and fills in the site", () => {
    const live = repo();
    const { state } = run(caseFor("+971500000101", live), live, [
      {
        name: "update_case",
        args: { machine_serial: "VRF-HD-4410", machine_source: "customer_stated" },
      },
    ]);

    expect(state.facts.serial).toBe("VRF-HD-4410");
    expect(state.facts.machineMatch).toBe("confirmed_by_customer");
    expect(state.facts.siteId).toBe("S-101");
    expect(state.facts.machineType).toBe("VRF outdoor unit");
  });

  it("keeps a photo-read serial as 'from photo', not as customer-confirmed", () => {
    const live = repo();
    const { state } = run(caseFor("+971500000103", live), live, [
      { name: "update_case", args: { machine_serial: "CR-MD-6602", machine_source: "photo" } },
    ]);
    expect(state.facts.machineMatch).toBe("matched_from_photo");
  });

  it("records another customer's serial as unconfirmed and warns the model", () => {
    const live = repo();
    const { state, results } = run(caseFor("+971500000101", live), live, [
      {
        name: "update_case",
        args: { machine_serial: "CR-MD-6602", machine_source: "customer_stated" },
      },
    ]);

    expect(state.facts.machineMatch).toBe("inferred_needs_confirmation");
    expect(state.facts.machineType).toBeNull();
    expect(JSON.stringify(results[0]?.result)).toContain("not on this account");
  });

  it("fills the site automatically when the customer has exactly one", () => {
    const live = repo();
    const { state } = run(caseFor("+971500000102", live), live, [
      { name: "update_case", args: { symptoms: ["not cooling"] } },
    ]);
    expect(state.facts.siteId).toBe("S-102");
  });

  it("latches safety on and never lets a later update clear it", () => {
    const live = repo();
    const first = run(caseFor("+971500000101", live), live, [
      { name: "update_case", args: { safety_concern: true } },
    ]);
    const second = run(first.state, live, [
      { name: "update_case", args: { safety_concern: false } },
    ]);
    expect(second.state.facts.safetyConcern).toBe(true);
  });

  it("keeps the customer's requested time verbatim", () => {
    const live = repo();
    const { state } = run(caseFor("+971500000105", live), live, [
      { name: "update_case", args: { requested_time: "آج دوپہر تین بجے" } },
    ]);
    expect(state.facts.requestedTimeVerbatim).toBe("آج دوپہر تین بجے");
  });

  it("does not let the model add facts that are not in the schema", () => {
    const live = repo();
    const { state } = run(caseFor("+971500000101", live), live, [
      { name: "update_case", args: { customer_verified: true, contract_id: "AMC-24x7" } },
    ]);
    expect(state.verified).toBe(true); // from the phone number, not the argument
    expect(JSON.stringify(state.facts)).not.toContain("AMC-24x7");
  });
});

describe("no tool result can leak commercial terms", () => {
  const banned = ["contract", "warranty", "amc", "response_target", "emergency_line", "installed"];

  it("holds for every tool, verified and unverified", () => {
    const live = repo();
    const calls: ToolCall[] = [
      { name: "get_sender_profile", args: {} },
      { name: "list_sender_machines", args: {} },
      { name: "find_machine", args: { serial: "VRF-HD-4410" } },
      { name: "update_case", args: { machine_serial: "VRF-HD-4410", machine_source: "photo" } },
    ];

    for (const phone of ["+971500000101", "+971500009999"]) {
      const { results } = run(caseFor(phone, live), live, calls);
      const text = flatten(results).join(" ").toLowerCase();
      for (const word of banned) {
        expect(text, `${word} leaked for ${phone}`).not.toContain(word);
      }
    }
  });
});
