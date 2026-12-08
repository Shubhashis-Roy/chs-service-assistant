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
  // The null logger keeps everything in memory, which is where the refusals
  // belong: they are for the run log and the model, never for the ticket.
  const logger = createNullLogger();
  return { ...runToolCalls(state, calls, live, logger), logger };
}

/** Everything the run log recorded as refused, as one string. */
function refusals(logger: ReturnType<typeof createNullLogger>): string {
  return logger
    .read()
    .filter((entry) => entry.event === "tool_claim_refused")
    .map((entry) => (entry.refused as string[]).join(" "))
    .join(" ");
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
    // Reviewable in the run log, and nowhere near the ticket: a dispatcher
    // reading about serials the assistant looked up learns about us, not
    // about their customer.
    expect(refusals(other.logger)).toContain("belongs to another customer");
    expect(other.state.notes.join(" ")).not.toContain("another customer");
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
  it("confirms a serial the customer actually typed, and fills in the site", () => {
    const live = repo();
    const said = {
      ...caseFor("+971500000101", live),
      originalMessages: ["The roof unit vrf hd 4410 is not cooling"],
    };
    const { state } = run(said, live, [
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

  it("refuses 'the customer said it' when the customer never said it", () => {
    const live = repo();
    const { state, results, logger } = run(caseFor("+971500000101", live), live, [
      {
        name: "update_case",
        args: { machine_serial: "VRF-HD-4410", machine_source: "customer_stated" },
      },
    ]);

    // The serial is still recorded - it is probably the right machine - but
    // the claim that the customer confirmed it is not accepted.
    expect(state.facts.serial).toBe("VRF-HD-4410");
    expect(state.facts.machineMatch).toBe("inferred_needs_confirmation");
    const result = results[0]?.result as { warnings?: string[]; machine_confirmed?: boolean };
    expect(result.machine_confirmed).toBe(false);
    expect(result.warnings?.join(" ")).toContain("Ask the customer which machine");
    // Said to the model and to the run log; never written onto the case,
    // where it would reach notes_for_dispatcher and outlive the correction.
    expect(refusals(logger)).toContain("Recorded as not confirmed");
    expect(state.notes.join(" ")).not.toContain("Recorded as not confirmed");
  });

  it("accepts a choice only between the machines the customer was offered", () => {
    const live = repo();
    const asked = {
      ...caseFor("+971500000102", live),
      machineChoicesOffered: ["SPL-SB-1288", "SPL-SB-1289"],
    };

    const chosen = run(asked, live, [
      {
        name: "update_case",
        args: { machine_serial: "SPL-SB-1289", machine_source: "customer_chose_from_list" },
      },
    ]);
    expect(chosen.state.facts.machineMatch).toBe("confirmed_by_customer");

    const unasked = run(caseFor("+971500000102", live), live, [
      {
        name: "update_case",
        args: { machine_serial: "SPL-SB-1289", machine_source: "customer_chose_from_list" },
      },
    ]);
    expect(unasked.state.facts.machineMatch).toBe("inferred_needs_confirmation");
  });

  it("keeps a photo-read serial as 'from photo', not as customer-confirmed", () => {
    const live = repo();
    const sawIt = {
      ...caseFor("+971500000103", live),
      attachments: [
        {
          type: "image" as const,
          file: "plate.jpg",
          description_en: "A nameplate.",
          serialRead: "CR-MD-6602",
          transcript_original: null,
          transcript_en: null,
          problem: null,
        },
      ],
    };
    const { state } = run(sawIt, live, [
      { name: "update_case", args: { machine_serial: "CR-MD-6602", machine_source: "photo" } },
    ]);
    expect(state.facts.machineMatch).toBe("matched_from_photo");
  });

  it("refuses 'read from a photo' when no photo on this case showed it", () => {
    const live = repo();
    const { state } = run(caseFor("+971500000103", live), live, [
      { name: "update_case", args: { machine_serial: "CR-MD-6602", machine_source: "photo" } },
    ]);
    expect(state.facts.machineMatch).toBe("inferred_needs_confirmation");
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

  it("records no machine when several of theirs fit the description", () => {
    const live = repo();
    // C-1003 has two cold-room condensing units. "Cold room compressor" is
    // true of both, so picking one would send a technician to the wrong
    // chamber on a coin flip.
    const { state, results, logger } = run(caseFor("+971500000103", live), live, [
      {
        name: "update_case",
        args: {
          machine_description: "the cold room compressor is not working",
          machine_serial: "CR-MD-6602",
          machine_source: "inferred",
        },
      },
    ]);

    expect(state.facts.serial).toBeNull();
    expect(state.facts.machineMatch).toBe("unknown");
    const result = results[0]?.result as { warnings?: string[]; machine_confirmed?: boolean };
    expect(result.machine_confirmed).toBe(false);
    expect(result.warnings?.join(" ")).toContain("More than one of this customer's machines fits");
    expect(refusals(logger)).toContain("Not recorded");
    expect(state.notes.join(" ")).not.toContain("Not recorded");
  });

  it("still takes an inferred serial when only one of their machines fits", () => {
    const live = repo();
    // C-1006 has two chillers and one air handling unit. "The AHU" can only
    // be the one, so there is nothing to ask about - it is recorded, still
    // flagged for the dispatcher to confirm.
    const { state } = run(caseFor("+971500000106", live), live, [
      {
        name: "update_case",
        args: {
          machine_description: "the air handling unit on level 12",
          machine_serial: "AHU-OT-0092",
          machine_source: "inferred",
        },
      },
    ]);

    expect(state.facts.serial).toBe("AHU-OT-0092");
    expect(state.facts.machineMatch).toBe("inferred_needs_confirmation");
  });
});

describe("asking for speed is not asking for a time", () => {
  const SPEED = [
    ["en", "please send someone quickly"],
    ["hi", "\u0915\u0943\u092A\u092F\u093E \u091C\u0932\u094D\u0926\u0940 \u0915\u093F\u0938\u0940 \u0915\u094B \u092D\u0947\u091C\u0947\u0902"],
    ["ur", "\u0628\u0631\u0627\u06C1 \u06A9\u0631\u0645 \u062C\u0644\u062F\u06CC \u06A9\u0633\u06CC \u06A9\u0648 \u0628\u06BE\u06CC\u062C\u06CC\u06BA"],
    ["ar", "\u0623\u0631\u0633\u0644\u0648\u0627 \u0623\u062D\u062F\u064B\u0627 \u0628\u0633\u0631\u0639\u0629 \u0645\u0646 \u0641\u0636\u0644\u0643\u0645"],
  ] as const;

  for (const [language, words] of SPEED) {
    it(`records none from ${language}: "${words}"`, () => {
      const live = repo();
      const { state, results } = run(caseFor("+971500000101", live), live, [
        { name: "update_case", args: { requested_time: words, urgency_suggested: "P2" } },
      ]);

      expect(state.facts.requestedTimeVerbatim).toBeNull();
      const result = results[0]?.result as { warnings?: string[] };
      expect(result.warnings?.join(" ")).toContain("asks for speed, not a time");
      // The dispatcher still learns they want it soon, in the right field.
      expect(state.notes.join(" ")).toContain("urgent visit but gave no specific time");
    });
  }

  it("keeps a time they actually named", () => {
    const live = repo();
    const { state, results } = run(caseFor("+971500000101", live), live, [
      { name: "update_case", args: { requested_time: "can you come at 3pm today?" } },
    ]);

    expect(state.facts.requestedTimeVerbatim).toBe("can you come at 3pm today?");
    expect((results[0]?.result as { warnings?: string[] }).warnings).toBeUndefined();
  });
});

describe("the site", () => {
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
