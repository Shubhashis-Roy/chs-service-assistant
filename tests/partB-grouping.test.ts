import { describe, expect, it } from "vitest";

import { buildComponents, linkReasons } from "../src/core/partB/grouping.ts";
import { loadNight } from "../src/core/partB/load.ts";
import { buildMeterCases, pickPrimary } from "../src/core/partB/meterLevel.ts";
import type { CalloutRow } from "../src/core/partB/types.ts";
import { groupingOptions, meterCase, writeNight } from "./helpers/partB.ts";

describe("merging a meter's flag rows", () => {
  it("turns one meter's three rules into one job, headed by the worst and most specific", () => {
    const dir = writeNight({
      night: "2027-01-05",
      meters: [
        { meterId: "MTR-Z1", buildingId: "BLK-Z", unit: "Z-1", floor: 1, gatewayId: "GW-Z1", installed: "2024-01-01", typicalKwhPerNight: 30 },
      ],
      flags: [
        { flagId: "1", meterId: "MTR-Z1", buildingId: "BLK-Z", unit: "Z-1", floor: 1, rule: "E5", severity: "Medium", message: "power mismatch", nightsInARow: 3, firstFlaggedNight: "2027-01-03" },
        { flagId: "2", meterId: "MTR-Z1", buildingId: "BLK-Z", unit: "Z-1", floor: 1, rule: "T2", severity: "High", message: "return colder", nightsInARow: 3, firstFlaggedNight: "2027-01-03", supplyC: 7, returnC: 6.2 },
        { flagId: "3", meterId: "MTR-Z1", buildingId: "BLK-Z", unit: "Z-1", floor: 1, rule: "F2", severity: "Low", message: "valve open", nightsInARow: 3, firstFlaggedNight: "2027-01-03" },
      ],
      readings: [
        { meterId: "MTR-Z1", night: "2027-01-04", coolingKwh: 100 },
        { meterId: "MTR-Z1", night: "2027-01-05", coolingKwh: 112 },
      ],
    });

    const cases = buildMeterCases(loadNight(dir));
    expect(cases).toHaveLength(1);
    const only = cases[0];
    expect(only?.primaryRule).toBe("T2");
    expect(only?.alsoFlagged.map((f) => f.rule).sort()).toEqual(["E5", "F2"]);
    // T2 already accounts for both, so neither becomes its own work order.
    expect(only?.alsoFlagged.every((f) => f.explainedByPrimary)).toBe(true);
  });

  it("prefers the more specific register rule when severity ties", () => {
    const base = {
      night: "2026-11-26",
      buildingId: "BLK-A",
      buildingName: "Block A",
      unit: "A-1",
      floor: 1,
      meterId: "MTR-A1",
      severity: "High" as const,
      message: "",
      nightsInARow: 1,
      firstFlaggedNight: "2026-11-26",
      supplyC: null,
      returnC: null,
      flowM3h: null,
      powerKw: null,
      coolingKwh: null,
      volumeM3: null,
    };
    expect(
      pickPrimary([
        { ...base, flagId: "a", rule: "R1" },
        { ...base, flagId: "b", rule: "R3" },
      ]).rule,
    ).toBe("R3");
  });
});

describe("linkReasons", () => {
  it("links two meters behind one gateway", () => {
    const a = meterCase({ meterId: "M1", gatewayId: "GW-1", installed: "2020-01-01", firstFlaggedNight: "2026-11-01" });
    const b = meterCase({ meterId: "M2", gatewayId: "GW-1", installed: "2023-06-01", firstFlaggedNight: "2026-11-20" });
    expect(linkReasons(a, b)).toContain("gateway");
  });

  it("finds nothing linking two meters on different gateways, dates apart", () => {
    const a = meterCase({ meterId: "M1", gatewayId: "GW-1", installed: "2020-01-01", firstFlaggedNight: "2026-11-01" });
    const b = meterCase({ meterId: "M2", gatewayId: "GW-9", installed: "2023-06-01", firstFlaggedNight: "2026-11-20" });
    expect(linkReasons(a, b)).toEqual([]);
  });

  it("links meters that failed in exactly the same way, whatever their gateway", () => {
    const a = meterCase({ meterId: "M1", gatewayId: "GW-1", installed: "2020-01-01", firstFlaggedNight: "2026-11-01", signature: "R1 drop of 450.0 kWh" });
    const b = meterCase({ meterId: "M2", gatewayId: "GW-9", installed: "2023-06-01", firstFlaggedNight: "2026-11-20", signature: "R1 drop of 450.0 kWh" });
    expect(linkReasons(a, b)).toEqual(["signature"]);
  });
});

describe("linking on the night a flag started", () => {
  const sameNight = {
    installed: "2024-01-01",
    firstFlaggedNight: "2026-11-26",
    gatewayId: "GW-1",
  };

  it("does not link two flags that are both new tonight by their date alone", () => {
    // Every flag raised tonight carries tonight's date, so sharing it is not
    // evidence of anything.
    const a = meterCase({ meterId: "M1", ...sameNight, gatewayId: "GW-1", nightsInARow: 1 });
    const b = meterCase({ meterId: "M2", ...sameNight, gatewayId: "GW-8", installed: "2022-06-06", nightsInARow: 1 });
    expect(linkReasons(a, b)).toEqual([]);

    const { components } = buildComponents([a, b], [], groupingOptions());
    expect(components).toHaveLength(1);
    expect(components[0]?.sharedCause).toBe("none");
  });

  it("still links two flags that have been running and started within a night", () => {
    const a = meterCase({ meterId: "M1", gatewayId: "GW-1", installed: "2024-01-01", firstFlaggedNight: "2026-11-22", nightsInARow: 5 });
    const b = meterCase({ meterId: "M2", gatewayId: "GW-8", installed: "2022-06-06", firstFlaggedNight: "2026-11-23", nightsInARow: 4 });
    expect(linkReasons(a, b)).toEqual(["first_flagged"]);
  });

  it("does not let a new flag ride on a running one's start date", () => {
    const running = meterCase({ meterId: "M1", gatewayId: "GW-1", installed: "2024-01-01", firstFlaggedNight: "2026-11-25", nightsInARow: 2 });
    const fresh = meterCase({ meterId: "M2", gatewayId: "GW-8", installed: "2022-06-06", firstFlaggedNight: "2026-11-26", nightsInARow: 1 });
    expect(linkReasons(running, fresh)).toEqual([]);
  });
});

describe("buildComponents", () => {
  it("never puts meters with different money outcomes in one group", () => {
    // Same building, same rule, same gateway: everything links them except
    // what the flag actually costs, and that is enough to keep them apart.
    const cases = [
      meterCase({ meterId: "M1", gatewayId: "GW-2", primaryRule: "U1", installed: "2024-01-01", firstFlaggedNight: "2026-11-22", nightsInARow: 5 }),
      meterCase({ meterId: "M2", gatewayId: "GW-2", primaryRule: "U1", installed: "2024-01-03", firstFlaggedNight: "2026-11-22", nightsInARow: 5 }),
    ];
    expect(linkReasons(cases[0]!, cases[1]!).length).toBeGreaterThan(0);

    const outcomes: Record<string, string> = {
      M1: "none|catch_up",
      M2: "too_high|unexplained_spike",
    };
    const { components } = buildComponents(
      cases,
      [],
      groupingOptions((item) => outcomes[item.meterId] ?? "none|standard"),
    );
    expect(components).toHaveLength(2);
    expect(components.map((c) => c.meterIds)).toEqual([["M1"], ["M2"]]);
  });

  const far = { installed: "2020-01-01", firstFlaggedNight: "2026-11-01" };

  it("puts the meters on a shared gateway together and leaves the odd one out", () => {
    const cases = [
      meterCase({ meterId: "M1", gatewayId: "GW-3", primaryRule: "U2", ...far }),
      meterCase({ meterId: "M2", gatewayId: "GW-3", primaryRule: "U2", installed: "2021-03-04", firstFlaggedNight: "2026-11-20" }),
      meterCase({ meterId: "M3", gatewayId: "GW-3", primaryRule: "U2", installed: "2022-07-09", firstFlaggedNight: "2026-11-24" }),
      meterCase({ meterId: "M9", gatewayId: "GW-7", primaryRule: "U2", installed: "2019-02-02", firstFlaggedNight: "2026-10-02" }),
    ];

    const { components } = buildComponents(cases, [], groupingOptions());
    const shared = components.find((c) => c.meterIds.length === 3);
    const alone = components.find((c) => c.meterIds.includes("M9"));

    expect(shared?.meterIds).toEqual(["M1", "M2", "M3"]);
    expect(shared?.sharedCause).toBe("probable");
    expect(shared?.links.join(" ")).toContain("GW-3");
    expect(alone?.meterIds).toEqual(["M9"]);
    expect(alone?.sharedCause).toBe("none");
  });

  it("calls a linked pair possible rather than probable", () => {
    const cases = [
      meterCase({ meterId: "M1", gatewayId: "GW-3", primaryRule: "F2", ...far }),
      meterCase({ meterId: "M2", gatewayId: "GW-3", primaryRule: "F2", installed: "2021-03-04", firstFlaggedNight: "2026-11-20" }),
    ];
    const { components } = buildComponents(cases, [], groupingOptions());
    expect(components[0]?.sharedCause).toBe("possible");
  });

  it("notes it when the dashboard's call-out and the grouping disagree, and why", () => {
    const callout: CalloutRow = {
      night: "2026-11-26",
      buildingId: "BLK-X",
      buildingName: "Block X",
      rule: "U2",
      metersFlagged: 3,
      metersChecked: 90,
      line: "3 of 90 meters broke U2",
    };
    const cases = [
      meterCase({ meterId: "M1", gatewayId: "GW-3", primaryRule: "U2", ...far }),
      meterCase({ meterId: "M2", gatewayId: "GW-3", primaryRule: "U2", installed: "2021-03-04", firstFlaggedNight: "2026-11-20" }),
      meterCase({ meterId: "M9", gatewayId: "GW-7", primaryRule: "U2", installed: "2019-02-02", firstFlaggedNight: "2026-10-02" }),
    ];

    const { components, calloutChecks } = buildComponents(cases, [callout], groupingOptions());
    // Two meters, but the call-out is about this building and rule, so it is
    // still the shared cause the dashboard is pointing at.
    expect(components.find((c) => c.meterIds.length === 2)?.sharedCause).toBe("probable");
    expect(calloutChecks.join(" ")).toContain("dashboard says 3 meters");
    expect(calloutChecks.join(" ")).toContain("M9");
    expect(calloutChecks.join(" ")).toContain("GW-7");
  });

  it("rolls unrelated singletons of the same rule and owner into one visit", () => {
    const cases = [
      meterCase({ meterId: "M1", gatewayId: "GW-1", primaryRule: "T1", installed: "2020-01-01", firstFlaggedNight: "2026-11-01" }),
      meterCase({ meterId: "M2", gatewayId: "GW-5", primaryRule: "T1", installed: "2022-05-05", firstFlaggedNight: "2026-11-10" }),
      meterCase({ meterId: "M3", gatewayId: "GW-9", primaryRule: "T1", installed: "2023-09-09", firstFlaggedNight: "2026-11-20" }),
    ];
    const { components } = buildComponents(cases, [], groupingOptions());
    expect(components).toHaveLength(1);
    expect(components[0]?.sharedCause).toBe("none");
    expect(components[0]?.meterIds).toEqual(["M1", "M2", "M3"]);
    expect(components[0]?.links.join(" ")).toContain("one visit, separate repairs");
  });

  it("keeps singletons apart when different teams would be sent", () => {
    const cases = [
      meterCase({ meterId: "M1", gatewayId: "GW-1", primaryRule: "T1", installed: "2020-01-01", firstFlaggedNight: "2026-11-01" }),
      meterCase({ meterId: "M2", gatewayId: "GW-5", primaryRule: "R3", installed: "2022-05-05", firstFlaggedNight: "2026-11-10" }),
    ];
    const { components } = buildComponents(cases, [], groupingOptions());
    expect(components).toHaveLength(2);
  });
});
