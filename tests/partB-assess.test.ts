import { describe, expect, it } from "vitest";

import { assessGroup, workedCorrectlyBefore } from "../src/core/partB/assess.ts";
import { sumMoney, priceMeter } from "../src/core/partB/money.ts";
import { RULES } from "../src/core/partB/rules.ts";
import type { GroupContext } from "../src/core/partB/assess.ts";
import type { MeterCase, Tariff } from "../src/core/partB/types.ts";
import { meterCase } from "./helpers/partB.ts";

const tariff: Tariff = {
  currency: "AED",
  perKwh: 0.5,
  conversionConstant: 1.163,
  typicalDeltaTC: 2,
  label: "test",
};

function context(members: MeterCase[], overrides: Partial<GroupContext> = {}): GroupContext {
  return {
    rule: members[0]?.primaryRule ?? "T1",
    members,
    sharedCause: members.length > 2 ? "probable" : "none",
    calloutMatched: false,
    buildingMetersChecked: 120,
    ...overrides,
  };
}

function assess(members: MeterCase[], overrides: Partial<GroupContext> = {}) {
  const ctx = context(members, overrides);
  return assessGroup(ctx, sumMoney(members.map((m) => priceMeter(m, tariff))));
}

describe("a rule that blames how the meter was fitted", () => {
  it("cannot explain a flow meter that ran forwards for weeks first", () => {
    const members = [
      meterCase({
        meterId: "M1",
        primaryRule: "F1",
        primarySeverity: "High",
        firstFlaggedNight: "2026-11-26",
        priorFlowNightsSeen: 13,
        priorForwardFlowNights: 13,
        // Temperatures deliberately useless here: only the flow history can
        // decide an F1, and this pins which history the rule table picked.
        priorNightsSeen: 13,
        priorNormalNights: 0,
      }),
    ];

    const worked = workedCorrectlyBefore(context(members));
    expect(worked?.evidence).toContain("ran water the right way");
    expect(worked?.ruledOut).toBe(RULES.F1.usualCause);

    const assessment = assess(members);
    expect(assessment.confidence).toBe("cannot_tell");
    // What the history shows, not a verdict on the textbook cause.
    expect(assessment.confidenceReason).toContain("was not there from installation");
    expect(assessment.confidenceReason).not.toContain("cannot be the cause");
    expect(assessment.confidenceReason).toContain("26 Nov 2026");
    expect(assessment.notes.join(" ")).toContain("what work was done");
  });

  it("keeps the textbook cause when the meter has no clean history behind it", () => {
    // A meter fitted backwards on day one never ran forwards, so there is
    // nothing to contradict and no reason to hedge.
    const members = [
      meterCase({
        meterId: "M1",
        primaryRule: "F1",
        primarySeverity: "High",
        priorFlowNightsSeen: 2,
        priorForwardFlowNights: 0,
      }),
    ];
    expect(workedCorrectlyBefore(context(members))).toBeNull();
    expect(assess(members).confidence).toBe(RULES.F1.defaultConfidence);
  });

  it("uses the temperature history for a rule about crossed sensors", () => {
    const members = [
      meterCase({
        meterId: "M1",
        primaryRule: "T2",
        primarySeverity: "High",
        firstFlaggedNight: "2026-11-21",
        priorNightsSeen: 8,
        priorNormalNights: 8,
        priorFlowNightsSeen: 0,
        priorForwardFlowNights: 0,
      }),
    ];
    const worked = workedCorrectlyBefore(context(members));
    expect(worked?.evidence).toContain("read a normal temperature difference");
    expect(assess(members).confidence).toBe("cannot_tell");
  });

  it("needs every meter in the group to have worked before, not just one", () => {
    const members = [
      meterCase({ meterId: "M1", primaryRule: "T2", primarySeverity: "High", priorNightsSeen: 8, priorNormalNights: 8 }),
      meterCase({ meterId: "M2", primaryRule: "T2", primarySeverity: "High", priorNightsSeen: 8, priorNormalNights: 0 }),
    ];
    expect(workedCorrectlyBefore(context(members))).toBeNull();
  });

  it("leaves a rule that blames nothing about the fitting alone", () => {
    const members = [
      meterCase({ meterId: "M1", primaryRule: "T1", primarySeverity: "High", priorNightsSeen: 10, priorNormalNights: 10 }),
    ];
    expect(RULES.T1.installationEvidence).toBeNull();
    expect(workedCorrectlyBefore(context(members))).toBeNull();
    expect(assess(members).confidence).toBe("high");
  });
});
