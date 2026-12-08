import { describe, expect, it } from "vitest";

import { groupFacts, nightFacts } from "../src/core/partB/facts.ts";
import { round2 } from "../src/core/partB/money.ts";
import { checkText } from "../src/core/partB/textCheck.ts";
import { runTriage } from "../src/core/partB/triage.ts";
import { createNullLogger } from "../src/core/shared/logger.ts";
import { twoJobNight } from "./helpers/partB.ts";

/**
 * The fact check, on its own.
 *
 * Both of these came out of a real record run: the checker reported
 * "no-action" as an invented meter id, and the model wrote AED 1622.74 after
 * being handed 1622.749999999994 in its facts. One was the checker being
 * wrong, the other was the packet being careless; neither needed a model to
 * reproduce.
 */

const PACKET = {
  building_id: "BLK-A",
  building_name: "Block A",
  no_action_flags: 3,
  meters: [{ meter_id: "MTR-A0101", unit: "A-101", gateway_id: "GW-A1" }],
  bill_too_high: { aed_total: 1622.75 },
  how_the_money_was_worked_out: ["a catch-up after missed nights"],
};

function check(text: string) {
  return checkText([text], { packet: PACKET, confidence: "high" });
}

describe("what counts as an identifier", () => {
  it("leaves ordinary hyphenated English alone", () => {
    const result = check(
      `Three no-action flags. A catch-up explains one. Re-commission the meter and do a ` +
        `day-to-day comparison afterwards.`,
    );
    expect(result.problems).toEqual([]);
    expect(result.ok).toBe(true);
  });

  it("accepts the identifiers the packet actually holds", () => {
    expect(check(`Meter MTR-A0101 in unit A-101, behind GW-A1 in BLK-A.`).ok).toBe(true);
  });

  it("still catches an invented id that has no digit in it", () => {
    // BLK- is a prefix this night uses, so BLK-Z is a claim about a building.
    const result = check(`Send the team to BLK-Z tonight.`);
    expect(result.ok).toBe(false);
    expect(result.problems.join(" ")).toContain("BLK-Z");
  });

  it("still catches an invented meter id", () => {
    const result = check(`Meter MTR-X9999 is reading backwards.`);
    expect(result.ok).toBe(false);
    expect(result.problems.join(" ")).toContain("MTR-X9999");
  });

  it("catches an invented code whose prefix the packet never uses", () => {
    // No prefix to recognise, but a digit is enough: no English word has one.
    const result = check(`Check panel PNL-7 on the riser.`);
    expect(result.ok).toBe(false);
    expect(result.problems.join(" ")).toContain("PNL-7");
  });
});

describe("figures", () => {
  it("rejects a figure truncated away from the one the report prints", () => {
    const result = check(`Residents may be owed AED 1622.74 back.`);
    expect(result.ok).toBe(false);
    expect(result.problems.join(" ")).toContain("1622.74");
  });

  it("accepts the same figure however it is written", () => {
    expect(check(`AED 1,622.75 so far.`).ok).toBe(true);
    expect(check(`about AED 1,623.`).ok).toBe(true);
  });
});

describe("the packet the model is given", () => {
  // A tariff that does not divide cleanly, so every figure arrives from the
  // arithmetic with more decimals than a bill ever has.
  const report = runTriage({
    dir: twoJobNight(0.333),
    logger: createNullLogger(),
    now: new Date("2026-11-26T04:00:00Z"),
  });

  function decimals(value: number): number {
    const text = String(value);
    const dot = text.indexOf(".");
    return dot === -1 ? 0 : text.length - dot - 1;
  }

  it("rounds a group's money to the figures the report prints", () => {
    const group = report.groups[0]!;
    const packet = groupFacts(group, report);

    expect(packet.aed_per_night).toBe(round2(group.money.aedPerNight));
    expect(decimals(packet.aed_per_night)).toBeLessThanOrEqual(2);
    expect(decimals(packet.aed_total)).toBeLessThanOrEqual(2);
    expect(packet.meters[0]).toBeDefined();
    for (const meter of packet.meters) {
      if (meter.increment_kwh !== null) expect(decimals(meter.increment_kwh)).toBeLessThanOrEqual(2);
      if (meter.increment_per_night !== null) {
        expect(decimals(meter.increment_per_night)).toBeLessThanOrEqual(2);
      }
    }
  });

  it("rounds the night's totals the same way", () => {
    const packet = nightFacts(report);
    const held = report.totals.byDirection.held;

    expect(packet.bill_held.aed_total).toBe(round2(held.aedTotal));
    expect(packet.bill_held.aed_per_night).toBe(round2(held.aedPerNight));
    for (const bucket of [packet.bill_held, packet.bill_too_low, packet.bill_too_high]) {
      expect(decimals(bucket.aed_total)).toBeLessThanOrEqual(2);
      expect(decimals(bucket.aed_per_night)).toBeLessThanOrEqual(2);
    }
  });

  it("leaves a missing figure missing rather than rounding it to zero", () => {
    const packet = nightFacts(report);
    const unchecked = report.totals.aedIfBilledUnchecked;
    expect(packet.aed_if_billed_unchecked).toBe(unchecked === null ? null : round2(unchecked));
  });
});
