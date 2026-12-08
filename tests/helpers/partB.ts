import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { ownerForSingleton } from "../../src/core/partB/assess.ts";
import type { GroupingOptions } from "../../src/core/partB/grouping.ts";
import type { MeterCase, RuleId, Severity } from "../../src/core/partB/types.ts";

/**
 * Grouping options for a test that is not about the outcome partition: every
 * meter shares one outcome, so only the link rules decide the groups.
 */
export function groupingOptions(
  outcomeOf: (item: MeterCase) => string = () => "held|reading_held",
): GroupingOptions {
  return { ownerForSingleton, outcomeOf };
}

/** A meter case with sane defaults, so a test only states what it is about. */
export function meterCase(overrides: Partial<MeterCase> = {}): MeterCase {
  return {
    meterId: "MTR-X0101",
    buildingId: "BLK-X",
    buildingName: "Block X",
    unit: "X-101",
    floor: 1,
    unitType: "apartment",
    gatewayId: "GW-X1",
    installed: "2024-01-01",
    night: "2026-11-26",
    primaryRule: "T1",
    primarySeverity: "High",
    primaryMessage: "",
    alsoFlagged: [],
    nightsInARow: 1,
    firstFlaggedNight: "2026-11-26",
    typicalKwhPerNight: 30,
    previousNight: "2026-11-25",
    gapNights: 1,
    incrementKwh: 30,
    incrementPerNight: 30,
    daysSinceInstall: 500,
    recentlyInstalled: false,
    priorNightsSeen: 10,
    priorNormalNights: 10,
    priorFlowNightsSeen: 10,
    priorForwardFlowNights: 10,
    signature: null,
    ...overrides,
  };
}

/**
 * Two jobs in one building, one the code is sure about (T1) and one it is not
 * (a lone R1, which is cannot_tell by the rule table). Small enough to read,
 * and enough to exercise both confidence paths in the AI checks.
 */
export function twoJobNight(tariffPerKwh?: number): string {
  const night = "2026-11-26";
  return writeNight({
    night,
    tariffPerKwh,
    meters: [
      { meterId: "MTR-A0101", buildingId: "BLK-A", unit: "A-101", floor: 1, gatewayId: "GW-A1", installed: "2024-01-01", typicalKwhPerNight: 26.3 },
      { meterId: "MTR-A0202", buildingId: "BLK-A", unit: "A-202", floor: 2, gatewayId: "GW-A2", installed: "2024-01-01", typicalKwhPerNight: 40.7 },
    ],
    flags: [
      {
        flagId: "F0001", meterId: "MTR-A0101", buildingId: "BLK-A", unit: "A-101", floor: 1,
        rule: "T1", severity: "High", message: "Supply temperature out of range.",
        nightsInARow: 2, firstFlaggedNight: "2026-11-25", supplyC: 120, returnC: 10, coolingKwh: 1000,
      },
      {
        flagId: "F0002", meterId: "MTR-A0202", buildingId: "BLK-A", unit: "A-202", floor: 2,
        rule: "R1", severity: "High", message: "Running total went backwards.",
        nightsInARow: 1, firstFlaggedNight: night, supplyC: 8, returnC: 10, coolingKwh: 1500,
      },
    ],
    readings: [
      { meterId: "MTR-A0101", night: "2026-11-24", coolingKwh: 940, supplyC: 8, returnC: 10 },
      { meterId: "MTR-A0101", night: "2026-11-25", coolingKwh: 970, supplyC: 120, returnC: 10 },
      { meterId: "MTR-A0101", night, coolingKwh: 1000, supplyC: 120, returnC: 10 },
      { meterId: "MTR-A0202", night: "2026-11-24", coolingKwh: 1920, supplyC: 8, returnC: 10 },
      { meterId: "MTR-A0202", night: "2026-11-25", coolingKwh: 2000, supplyC: 8, returnC: 10 },
      { meterId: "MTR-A0202", night, coolingKwh: 1500, supplyC: 8, returnC: 10 },
    ],
  });
}

export interface FlagSpec {
  flagId: string;
  meterId: string;
  buildingId: string;
  unit: string;
  floor: number;
  rule: RuleId;
  severity: Severity;
  message: string;
  nightsInARow: number;
  firstFlaggedNight: string;
  supplyC?: number;
  returnC?: number;
  coolingKwh?: number;
}

export interface MeterSpec {
  meterId: string;
  buildingId: string;
  unit: string;
  floor: number;
  gatewayId: string;
  installed: string;
  typicalKwhPerNight: number;
}

export interface ReadingSpec {
  meterId: string;
  night: string;
  coolingKwh: number;
  supplyC?: number;
  returnC?: number;
}

export interface NightSpec {
  night: string;
  flags: FlagSpec[];
  meters: MeterSpec[];
  readings: ReadingSpec[];
  buildings?: { buildingId: string; buildingName: string; metersChecked: number }[];
  callouts?: { buildingId: string; rule: RuleId; metersFlagged: number; line: string }[];
  tariffPerKwh?: number;
}

/**
 * Write one night's files to a fresh temp folder, in the same shape as
 * sample_data/partB. Lets a test prove the triage runs on a night it has never
 * seen, which is the whole point of nothing being hard-coded.
 */
export function writeNight(spec: NightSpec): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "chs-partb-"));

  const flagHeader =
    "flag_id,night,building_id,building_name,unit,floor,meter_id,rule,severity,message," +
    "nights_in_a_row,first_flagged_night,supply_c,return_c,flow_m3h,power_kw,cooling_kwh,volume_m3";
  const flagRows = spec.flags.map((f) =>
    [
      f.flagId, spec.night, f.buildingId, `Block ${f.buildingId.slice(-1)}`, f.unit,
      String(f.floor), f.meterId, f.rule, f.severity, `"${f.message}"`,
      String(f.nightsInARow), f.firstFlaggedNight,
      f.supplyC === undefined ? "" : String(f.supplyC),
      f.returnC === undefined ? "" : String(f.returnC),
      "0.5", "1.2",
      f.coolingKwh === undefined ? "" : String(f.coolingKwh),
      "100",
    ].join(","),
  );
  fs.writeFileSync(path.join(dir, "reading_flag.csv"), `${flagHeader}\n${flagRows.join("\n")}\n`);

  const meterHeader =
    "meter_id,building_id,unit,floor,unit_type,gateway_id,installed,typical_kwh_per_night";
  const meterRows = spec.meters.map((m) =>
    [m.meterId, m.buildingId, m.unit, String(m.floor), "apartment", m.gatewayId, m.installed,
      String(m.typicalKwhPerNight)].join(","),
  );
  fs.writeFileSync(path.join(dir, "meters.csv"), `${meterHeader}\n${meterRows.join("\n")}\n`);

  const readingHeader = "meter_id,night,cooling_kwh,volume_m3,flow_m3h,power_kw,supply_c,return_c";
  const readingRows = spec.readings.map((r) =>
    [r.meterId, r.night, String(r.coolingKwh), "100", "0.5", "1.2",
      r.supplyC === undefined ? "" : String(r.supplyC),
      r.returnC === undefined ? "" : String(r.returnC)].join(","),
  );
  fs.writeFileSync(
    path.join(dir, "readings_last14.csv"),
    `${readingHeader}\n${readingRows.join("\n")}\n`,
  );

  const buildings =
    spec.buildings ??
    [...new Set(spec.meters.map((m) => m.buildingId))].map((buildingId) => ({
      buildingId,
      buildingName: `Block ${buildingId.slice(-1)}`,
      metersChecked: 100,
    }));
  const buildingRows = buildings.map((b) =>
    [b.buildingId, b.buildingName, "10", String(b.metersChecked), "0", "0", "0", "0", "0"].join(","),
  );
  fs.writeFileSync(
    path.join(dir, "buildings.csv"),
    `building_id,building_name,floors,meters_checked,clean,problem_meters,high,medium,low\n${buildingRows.join("\n")}\n`,
  );

  const calloutRows = (spec.callouts ?? []).map((c) =>
    [spec.night, c.buildingId, `Block ${c.buildingId.slice(-1)}`, c.rule, String(c.metersFlagged),
      "100", "10.0", `"${c.line}"`].join(","),
  );
  fs.writeFileSync(
    path.join(dir, "building_callouts.csv"),
    `night,building_id,building_name,rule,meters_flagged,meters_checked,pct,line\n${calloutRows.join("\n")}${calloutRows.length > 0 ? "\n" : ""}`,
  );

  fs.writeFileSync(
    path.join(dir, "tariff_EXAMPLE.json"),
    JSON.stringify({
      label: "TEST ONLY",
      currency: "AED",
      cooling_tariff_per_kwh: spec.tariffPerKwh ?? 0.5,
      conversion_constant: 1.163,
      typical_delta_t_c: 2.0,
    }),
  );

  return dir;
}
