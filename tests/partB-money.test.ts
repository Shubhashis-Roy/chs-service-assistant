import { describe, expect, it } from "vitest";

import { isCatchUp, priceMeter, sumMoney } from "../src/core/partB/money.ts";
import type { Tariff } from "../src/core/partB/types.ts";
import { meterCase } from "./helpers/partB.ts";

const tariff: Tariff = {
  currency: "AED",
  perKwh: 0.5,
  conversionConstant: 1.163,
  typicalDeltaTC: 2,
  label: "test",
};

describe("priceMeter", () => {
  it("holds the bill for a High severity reading, at the unit's usual night", () => {
    const money = priceMeter(
      meterCase({ primaryRule: "T1", primarySeverity: "High", typicalKwhPerNight: 20, nightsInARow: 3 }),
      tariff,
    );
    expect(money.direction).toBe("held");
    expect(money.aedPerNight).toBe(10);
    expect(money.aedTotal).toBe(30);
  });

  it("shows what a reset meter would bill if nobody checked it", () => {
    const money = priceMeter(
      meterCase({
        primaryRule: "R1",
        primarySeverity: "High",
        typicalKwhPerNight: 20,
        incrementKwh: -450,
        incrementPerNight: -450,
      }),
      tariff,
    );
    expect(money.direction).toBe("held");
    expect(money.aedIfBilledUnchecked).toBe(-225);
  });

  it("treats a catch-up after missed nights as AED 0, not a spike", () => {
    const item = meterCase({
      primaryRule: "U1",
      primarySeverity: "Medium",
      typicalKwhPerNight: 16.8,
      gapNights: 4,
      incrementKwh: 78.7,
      incrementPerNight: 78.7 / 4,
      nightsInARow: 1,
    });
    expect(isCatchUp(item)).toBe(true);

    const money = priceMeter(item, tariff);
    expect(money.aedPerNight).toBe(0);
    expect(money.aedTotal).toBe(0);
    expect(money.direction).toBe("none");
    expect(money.basis).toContain("Catch-up after missed nights");
  });

  it("carries an unexplained U1 jump as a possible over-bill it cannot confirm", () => {
    const item = meterCase({
      primaryRule: "U1",
      primarySeverity: "Medium",
      typicalKwhPerNight: 33.7,
      gapNights: 1,
      incrementKwh: 165.3,
      incrementPerNight: 165.3,
    });
    expect(isCatchUp(item)).toBe(false);

    const money = priceMeter(item, tariff);
    expect(money.direction).toBe("too_high");
    expect(money.aedPerNight).toBeCloseTo((165.3 - 33.7) * 0.5, 6);
    expect(money.basis).toContain("Cannot tell");
  });

  it("prices E3 as revenue lost and E4 as a bill open to dispute", () => {
    const low = priceMeter(
      meterCase({
        primaryRule: "E3",
        primarySeverity: "Medium",
        typicalKwhPerNight: 32,
        incrementKwh: 3.5,
        incrementPerNight: 3.5,
        nightsInARow: 4,
      }),
      tariff,
    );
    expect(low.direction).toBe("too_low");
    expect(low.aedPerNight).toBeCloseTo((32 - 3.5) * 0.5, 6);
    expect(low.aedTotal).toBeCloseTo((32 - 3.5) * 0.5 * 4, 6);

    const high = priceMeter(
      meterCase({
        primaryRule: "E4",
        primarySeverity: "Medium",
        typicalKwhPerNight: 25.7,
        incrementKwh: 198.3,
        incrementPerNight: 198.3,
      }),
      tariff,
    );
    expect(high.direction).toBe("too_high");
    expect(high.aedPerNight).toBeCloseTo((198.3 - 25.7) * 0.5, 6);
  });

  it("leaves T3 at AED 0: the bill follows the cooling actually delivered", () => {
    const money = priceMeter(
      meterCase({
        primaryRule: "T3",
        primarySeverity: "Medium",
        typicalKwhPerNight: 40,
        incrementKwh: 20,
        incrementPerNight: 20,
        nightsInARow: 5,
      }),
      tariff,
    );
    expect(money.direction).toBe("none");
    expect(money.aedPerNight).toBe(0);
    expect(money.aedTotal).toBe(0);
    // The shortfall still has to be visible, or the job looks like nothing.
    expect(money.basis).toContain("50% less cooling");
  });

  it("gives a Low severity flag no bill effect", () => {
    const money = priceMeter(
      meterCase({ primaryRule: "F2", primarySeverity: "Low", nightsInARow: 6 }),
      tariff,
    );
    expect(money.direction).toBe("none");
    expect(money.aedTotal).toBe(0);
    expect(money.basis).toContain("not billed to the unit");
  });

  it("says so plainly when a Medium rule has no formula of its own", () => {
    const money = priceMeter(
      meterCase({ primaryRule: "E5", primarySeverity: "Medium" }),
      tariff,
    );
    expect(money.direction).toBe("none");
    expect(money.basis).toContain("does not show the bill moving");
  });
});

describe("sumMoney", () => {
  it("adds the meters up and keeps one line per distinct way a figure was reached", () => {
    const parts = [
      priceMeter(meterCase({ meterId: "M1", primaryRule: "T1", typicalKwhPerNight: 20 }), tariff),
      priceMeter(meterCase({ meterId: "M2", primaryRule: "T1", typicalKwhPerNight: 20 }), tariff),
    ];
    const total = sumMoney(parts);
    expect(total.aedPerNight).toBe(20);
    expect(total.basis).toHaveLength(1);
  });

  it("reports a held bill ahead of any other direction in the same group", () => {
    const parts = [
      priceMeter(meterCase({ meterId: "M1", primaryRule: "T1", typicalKwhPerNight: 2 }), tariff),
      priceMeter(
        meterCase({
          meterId: "M2",
          primaryRule: "E4",
          primarySeverity: "Medium",
          typicalKwhPerNight: 10,
          incrementKwh: 400,
          incrementPerNight: 400,
        }),
        tariff,
      ),
    ];
    expect(sumMoney(parts).direction).toBe("held");
  });
});
