import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { createNullLogger } from "../src/core/shared/logger.ts";
import { writeReport } from "../src/core/partB/report.ts";
import { runTriage } from "../src/core/partB/triage.ts";
import type { TriageReport } from "../src/core/partB/types.ts";
import { writeNight } from "./helpers/partB.ts";

const SAMPLE_DIR = path.join(process.cwd(), "sample_data", "partB");

function triage(dir: string): TriageReport {
  return runTriage({ dir, logger: createNullLogger(), now: new Date("2026-12-08T04:00:00Z") });
}

describe("runTriage over the shipped night", () => {
  const report = triage(SAMPLE_DIR);

  it("reads the night from the flags file rather than being told", () => {
    expect(report.night).toBe("2026-11-26");
  });

  it("produces one job per group of meters, not one per flag row", () => {
    expect(report.totals.flagRows).toBeGreaterThan(report.totals.meters);
    expect(report.totals.meters).toBeGreaterThan(report.totals.groups);
  });

  it("puts every meter in exactly one job or one no-action line", () => {
    const placed = [
      ...report.groups.flatMap((group) => group.meterIds),
      ...report.infoNotes.flatMap((note) => note.meterIds),
    ];
    expect(placed).toHaveLength(report.totals.meters);
    expect(new Set(placed).size).toBe(report.totals.meters);
  });

  it("counts each meter's money once, however many rules it broke", () => {
    expect(report.money).toHaveLength(report.totals.meters);
    expect(new Set(report.money.map((m) => m.meterId)).size).toBe(report.totals.meters);

    const perMeter = report.money.reduce((sum, m) => sum + m.aedTotal, 0);
    const perGroup = report.groups.reduce((sum, g) => sum + g.money.aedTotal, 0);
    const perDirection = Object.values(report.totals.byDirection).reduce(
      (sum, total) => sum + total.aedTotal,
      0,
    );
    expect(perGroup).toBeCloseTo(perMeter, 6);
    expect(perDirection).toBeCloseTo(perGroup, 6);

    // The meters that broke several rules are the ones this could go wrong on.
    const multiRule = report.meters.filter((m) => m.alsoFlagged.length > 0);
    expect(multiRule.length).toBeGreaterThan(0);
    for (const meter of multiRule) {
      expect(report.money.filter((m) => m.meterId === meter.meterId)).toHaveLength(1);
    }
  });

  it("sends a building-wide T3 to the plant operator, at no cost to the bill", () => {
    const plant = report.groups.find((g) => g.rule === "T3" && g.meterCount > 2);
    expect(plant?.owner).toBe("plant_operator");
    expect(plant?.money.direction).toBe("none");
    expect(plant?.money.aedTotal).toBe(0);
    // Costs nothing and still has to be fixed today: that is why reach is
    // scored separately from money.
    expect(plant?.urgency).toBe("today");
  });

  it("sends a frozen gateway to the developer, not to the flats", () => {
    const frozen = report.groups.find((g) => g.rule === "U2" && g.meterCount > 2);
    expect(frozen?.owner).toBe("developer");
    expect(frozen?.money.direction).toBe("held");
    expect(frozen?.cause).toContain("gateway");
  });

  it("says it cannot tell when a T2 meter read normally for weeks beforehand", () => {
    const swapped = report.groups.find((g) => g.rule === "T2" && g.meterCount > 2);
    expect(swapped?.confidence).toBe("cannot_tell");
    expect(swapped?.confidenceReason).toContain("read a normal temperature difference");
    expect(swapped?.confidenceReason).toContain("was not there from installation");
    expect(swapped?.confidenceReason).not.toContain("cannot be the cause");
    // Dates a person can read, not a list of ISO strings.
    expect(swapped?.confidenceReason).toMatch(/\d{1,2} [A-Z][a-z]{2} \d{4}/);
  });

  it("blames the pipeline when unrelated meters lose exactly the same kWh", () => {
    const pipeline = report.groups.find((g) => g.rule === "R1" && g.meterCount > 1);
    expect(pipeline?.owner).toBe("developer");
    expect(pipeline?.links.join(" ")).toContain("identical anomaly");
  });

  it("charges nothing for a meter that caught up after missed nights", () => {
    const catchUp = report.money.filter((m) => m.basis.includes("Catch-up after missed nights"));
    expect(catchUp.length).toBeGreaterThan(0);
    for (const meter of catchUp) {
      expect(meter.aedTotal).toBe(0);
      expect(meter.direction).toBe("none");
    }
  });

  it("turns a U1 that caught up after missed nights into a line, not a job", () => {
    expect(report.infoNotes.length).toBeGreaterThan(0);
    const noted = new Set(report.infoNotes.flatMap((note) => note.meterIds));
    for (const note of report.infoNotes) {
      expect(note.headline).toBe("Bill OK, no action");
      expect(note.detail).toContain("the bill is right");
    }
    // Nobody is sent anywhere for these.
    for (const group of report.groups) {
      for (const meterId of group.meterIds) expect(noted.has(meterId)).toBe(false);
    }
  });

  it("never mixes a catch-up and an unexplained jump in the same U1 job", () => {
    for (const group of report.groups.filter((g) => g.rule === "U1")) {
      expect(group.money.subCause).toBe("unexplained_spike");
      expect(group.money.direction).toBe("too_high");
    }
  });

  it("keeps every group to one money outcome", () => {
    for (const group of report.groups) {
      expect(group.money.subCause).not.toContain("+");
      const parts = report.money.filter((m) => group.meterIds.includes(m.meterId));
      expect(new Set(parts.map((m) => m.direction)).size).toBe(1);
    }
  });

  it("totals money by direction and never adds the directions together", () => {
    for (const [direction, total] of Object.entries(report.totals.byDirection)) {
      const mine = report.groups.filter((g) => g.money.direction === direction);
      expect(total.groups).toBe(mine.length);
      expect(total.meters).toBe(mine.reduce((sum, g) => sum + g.meterCount, 0));
      expect(total.aedTotal).toBeCloseTo(
        mine.reduce((sum, g) => sum + g.money.aedTotal, 0),
        6,
      );
    }
    expect(report.totals.byDirection.held.aedTotal).toBeGreaterThan(0);
    expect(report.totals.byDirection.too_low.aedTotal).toBeGreaterThan(0);
    expect(report.totals.byDirection.too_high.aedTotal).toBeGreaterThan(0);
    expect(report.totals.byDirection.none.aedTotal).toBe(0);
  });

  it("shows what a register fault would bill if nobody checked it", () => {
    const registerGroups = report.groups.filter((g) => ["R1", "R2", "R3"].includes(g.rule));
    expect(registerGroups.length).toBeGreaterThan(0);
    for (const group of registerGroups) {
      expect(group.money.aedIfBilledUnchecked).not.toBeNull();
    }
    // And never on a rule where the figure would mean nothing.
    for (const group of report.groups.filter((g) => !["R1", "R2", "R3"].includes(g.rule))) {
      expect(group.money.aedIfBilledUnchecked).toBeNull();
    }
    expect(report.totals.aedIfBilledUnchecked).toBeCloseTo(
      registerGroups.reduce((sum, g) => sum + (g.money.aedIfBilledUnchecked ?? 0), 0),
      6,
    );
  });

  it("says it cannot tell when an F1 meter ran the right way for weeks first", () => {
    const backwards = report.groups.filter((g) => g.rule === "F1");
    expect(backwards.length).toBeGreaterThan(0);
    for (const group of backwards) {
      expect(group.confidence).toBe("cannot_tell");
      expect(group.confidenceReason).toContain("ran water the right way");
    }
  });

  it("ranks by money and drops the no-bill-effect jobs to the end, urgency intact", () => {
    const amounts = report.groups.map((g) => g.money.aedTotal);
    const firstZero = amounts.findIndex((value) => value === 0);
    expect(firstZero).toBeGreaterThan(0);
    expect(amounts.slice(firstZero).every((value) => value === 0)).toBe(true);
    expect(amounts.slice(0, firstZero)).toEqual(
      [...amounts.slice(0, firstZero)].sort((a, b) => b - a),
    );
    expect(report.groups.slice(firstZero).some((g) => g.urgency === "today")).toBe(true);
  });

  it("leaves every work order a draft, written from the templates", () => {
    expect(report.groups.length).toBeGreaterThan(0);
    for (const group of report.groups) {
      expect(group.workOrder.status).toBe("draft");
      expect(group.workOrder.textSource).toBe("template");
      expect(group.workOrder.whatToCheck.length).toBeGreaterThan(0);
      expect(group.workOrder.where).toContain(group.buildingName);
    }
  });

  it("checks itself against the dashboard's own call-outs", () => {
    expect(report.calloutChecks.length).toBeGreaterThan(0);
    expect(report.calloutChecks.join(" ")).toContain("dashboard");
  });

  it("gives the same answer twice", () => {
    expect(JSON.stringify(triage(SAMPLE_DIR).groups)).toBe(JSON.stringify(report.groups));
  });
});

describe("runTriage on a night it has never seen", () => {
  it("works on another date, another building and another tariff", () => {
    const dir = writeNight({
      night: "2027-03-02",
      tariffPerKwh: 1,
      meters: [
        { meterId: "MTR-Q01", buildingId: "BLK-Q", unit: "Q-1", floor: 1, gatewayId: "GW-Q2", installed: "2021-01-01", typicalKwhPerNight: 40 },
        { meterId: "MTR-Q02", buildingId: "BLK-Q", unit: "Q-2", floor: 1, gatewayId: "GW-Q2", installed: "2021-02-01", typicalKwhPerNight: 20 },
        { meterId: "MTR-Q03", buildingId: "BLK-Q", unit: "Q-3", floor: 9, gatewayId: "GW-Q8", installed: "2019-05-05", typicalKwhPerNight: 10 },
      ],
      buildings: [{ buildingId: "BLK-Q", buildingName: "Block Q", metersChecked: 40 }],
      flags: [
        { flagId: "A", meterId: "MTR-Q01", buildingId: "BLK-Q", unit: "Q-1", floor: 1, rule: "U2", severity: "High", message: "frozen", nightsInARow: 2, firstFlaggedNight: "2027-03-01" },
        { flagId: "B", meterId: "MTR-Q02", buildingId: "BLK-Q", unit: "Q-2", floor: 1, rule: "U2", severity: "High", message: "frozen", nightsInARow: 2, firstFlaggedNight: "2027-03-01" },
        { flagId: "C", meterId: "MTR-Q03", buildingId: "BLK-Q", unit: "Q-3", floor: 9, rule: "F2", severity: "Low", message: "valve open", nightsInARow: 3, firstFlaggedNight: "2027-02-28" },
      ],
      readings: [
        { meterId: "MTR-Q01", night: "2027-03-01", coolingKwh: 1000 },
        { meterId: "MTR-Q01", night: "2027-03-02", coolingKwh: 1000 },
        { meterId: "MTR-Q02", night: "2027-03-01", coolingKwh: 500 },
        { meterId: "MTR-Q02", night: "2027-03-02", coolingKwh: 500 },
        { meterId: "MTR-Q03", night: "2027-03-01", coolingKwh: 300 },
        { meterId: "MTR-Q03", night: "2027-03-02", coolingKwh: 309 },
      ],
    });

    const report = triage(dir);
    expect(report.night).toBe("2027-03-02");
    expect(report.totals.meters).toBe(3);

    const frozen = report.groups.find((g) => g.rule === "U2");
    expect(frozen?.meterCount).toBe(2);
    expect(frozen?.owner).toBe("developer");
    // 60 kWh a night held, at the file's own tariff of 1.00, over 2 nights.
    expect(frozen?.money.aedPerNight).toBe(60);
    expect(frozen?.money.aedTotal).toBe(120);

    const valve = report.groups.find((g) => g.rule === "F2");
    expect(valve?.money.aedTotal).toBe(0);
    expect(valve?.rank).toBeGreaterThan(frozen?.rank ?? 0);
  });

  it("splits a catch-up from an unexplained jump even behind one gateway", () => {
    const dir = writeNight({
      night: "2027-05-05",
      meters: [
        { meterId: "MTR-Y01", buildingId: "BLK-Y", unit: "Y-1", floor: 1, gatewayId: "GW-Y1", installed: "2024-01-01", typicalKwhPerNight: 20 },
        { meterId: "MTR-Y02", buildingId: "BLK-Y", unit: "Y-2", floor: 1, gatewayId: "GW-Y1", installed: "2024-01-02", typicalKwhPerNight: 20 },
      ],
      flags: [
        { flagId: "A", meterId: "MTR-Y01", buildingId: "BLK-Y", unit: "Y-1", floor: 1, rule: "U1", severity: "Medium", message: "90 kWh since the last reading", nightsInARow: 1, firstFlaggedNight: "2027-05-05" },
        { flagId: "B", meterId: "MTR-Y02", buildingId: "BLK-Y", unit: "Y-2", floor: 1, rule: "U1", severity: "Medium", message: "100 kWh since the last reading", nightsInARow: 1, firstFlaggedNight: "2027-05-05" },
      ],
      readings: [
        // Y01 missed three nights and caught up: 22.5 kWh a night, normal.
        { meterId: "MTR-Y01", night: "2027-05-01", coolingKwh: 1000 },
        { meterId: "MTR-Y01", night: "2027-05-05", coolingKwh: 1090 },
        // Y02 was read last night and used five times its usual.
        { meterId: "MTR-Y02", night: "2027-05-04", coolingKwh: 500 },
        { meterId: "MTR-Y02", night: "2027-05-05", coolingKwh: 600 },
      ],
    });

    const report = triage(dir);
    expect(report.groups).toHaveLength(1);
    expect(report.groups[0]?.meterIds).toEqual(["MTR-Y02"]);
    expect(report.groups[0]?.money.direction).toBe("too_high");
    expect(report.groups[0]?.money.aedTotal).toBe((100 - 20) * 0.5);

    expect(report.infoNotes).toHaveLength(1);
    expect(report.infoNotes[0]?.meterIds).toEqual(["MTR-Y01"]);
    expect(report.infoNotes[0]?.headline).toBe("Bill OK, no action");
  });

  it("writes the report under the night it triaged", () => {
    const dir = writeNight({
      night: "2027-04-09",
      meters: [{ meterId: "MTR-W01", buildingId: "BLK-W", unit: "W-1", floor: 2, gatewayId: "GW-W1", installed: "2021-01-01", typicalKwhPerNight: 25 }],
      flags: [{ flagId: "A", meterId: "MTR-W01", buildingId: "BLK-W", unit: "W-1", floor: 2, rule: "T1", severity: "High", message: "sensor at 120 C", nightsInARow: 1, firstFlaggedNight: "2027-04-09" }],
      readings: [
        { meterId: "MTR-W01", night: "2027-04-08", coolingKwh: 800 },
        { meterId: "MTR-W01", night: "2027-04-09", coolingKwh: 825 },
      ],
    });

    const out = fs.mkdtempSync(path.join(os.tmpdir(), "chs-partb-out-"));
    const written = writeReport(out, triage(dir));

    expect(written.jsonFile).toBe(path.join(out, "2027-04-09", "triage.json"));
    expect(fs.existsSync(written.summaryFile)).toBe(true);

    const summary = fs.readFileSync(written.summaryFile, "utf8");
    expect(summary).toContain("Nothing here has been sent");
    expect(summary).toContain("MTR-W01");
    expect(summary).toContain("Bill held");
    expect(summary).toContain("Bill too low");
    expect(summary).toContain("Bill too high");
    expect(summary).toContain("If billed unchecked");

    const saved = JSON.parse(fs.readFileSync(written.jsonFile, "utf8")) as TriageReport;
    expect(saved.groups[0]?.workOrder.status).toBe("draft");
  });
});
