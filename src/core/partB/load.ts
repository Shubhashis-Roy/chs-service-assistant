import fs from "node:fs";
import path from "node:path";

import { CsvError, optionalNumber, parseCsv, requireNumber, requireText } from "./csv.ts";
import { isRuleId } from "./rules.ts";
import type {
  BuildingRow,
  CalloutRow,
  FlagRow,
  MeterRow,
  NightData,
  ReadingRow,
  Severity,
  Tariff,
} from "./types.ts";

/**
 * Read one night's files. Nothing here knows about a particular building,
 * meter or date: the night itself is taken from the flags file, so the same
 * code runs on tomorrow's drop as long as the columns are the same.
 */

export const FLAGS_FILE = "reading_flag.csv";
export const READINGS_FILE = "readings_last14.csv";
export const METERS_FILE = "meters.csv";
export const BUILDINGS_FILE = "buildings.csv";
export const CALLOUTS_FILE = "building_callouts.csv";
export const TARIFF_FILES = ["tariff_EXAMPLE.json", "tariff.json"];

export class NightDataError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NightDataError";
  }
}

function readFile(dir: string, name: string): string {
  const file = path.join(dir, name);
  if (!fs.existsSync(file)) {
    throw new NightDataError(`${file} not found. Point --dir at a folder holding ${name}.`);
  }
  return fs.readFileSync(file, "utf8");
}

function asSeverity(value: string, where: string): Severity {
  if (value === "High" || value === "Medium" || value === "Low") return value;
  throw new NightDataError(`${where}: severity must be High, Medium or Low, got "${value}"`);
}

function readTariff(dir: string): Tariff {
  const name = TARIFF_FILES.find((candidate) => fs.existsSync(path.join(dir, candidate)));
  if (!name) {
    throw new NightDataError(
      `No tariff file in ${dir}. Expected one of: ${TARIFF_FILES.join(", ")}.`,
    );
  }

  const parsed: unknown = JSON.parse(readFile(dir, name));
  if (typeof parsed !== "object" || parsed === null) {
    throw new NightDataError(`${name} is not a JSON object`);
  }
  const raw = parsed as Record<string, unknown>;

  const perKwh = raw.cooling_tariff_per_kwh;
  if (typeof perKwh !== "number" || !Number.isFinite(perKwh) || perKwh <= 0) {
    throw new NightDataError(`${name}: cooling_tariff_per_kwh must be a positive number`);
  }

  return {
    currency: typeof raw.currency === "string" ? raw.currency : "AED",
    perKwh,
    conversionConstant:
      typeof raw.conversion_constant === "number" ? raw.conversion_constant : 1.163,
    typicalDeltaTC: typeof raw.typical_delta_t_c === "number" ? raw.typical_delta_t_c : 2,
    label: typeof raw.label === "string" ? raw.label : name,
  };
}

export function loadNight(dir: string): NightData {
  const notes: string[] = [];

  const flagTable = parseCsv(readFile(dir, FLAGS_FILE), FLAGS_FILE, [
    "flag_id", "night", "building_id", "meter_id", "rule", "severity", "message",
    "nights_in_a_row", "first_flagged_night",
  ]);
  if (flagTable.rows.length === 0) throw new NightDataError(`${FLAGS_FILE} has no rows`);

  // The night under triage is the latest one in the flags file. Earlier rows in
  // the same file belong to a previous run and are left out, not silently mixed.
  const nights = [...new Set(flagTable.rows.map((row) => requireText(row, "night", FLAGS_FILE)))];
  nights.sort();
  const night = nights[nights.length - 1];
  if (night === undefined) throw new NightDataError(`${FLAGS_FILE} has no night column values`);
  if (nights.length > 1) {
    notes.push(
      `${FLAGS_FILE} holds ${nights.length} nights (${nights.join(", ")}); ` +
        `triaged the latest, ${night}.`,
    );
  }

  const unknownRules = new Set<string>();
  const flags: FlagRow[] = [];
  for (const row of flagTable.rows) {
    if (row.night !== night) continue;
    const rule = requireText(row, "rule", FLAGS_FILE);
    if (!isRuleId(rule)) {
      unknownRules.add(rule);
      continue;
    }
    flags.push({
      flagId: requireText(row, "flag_id", FLAGS_FILE),
      night,
      buildingId: requireText(row, "building_id", FLAGS_FILE),
      buildingName: row.building_name ?? requireText(row, "building_id", FLAGS_FILE),
      unit: row.unit ?? "",
      floor: optionalNumber(row, "floor") ?? 0,
      meterId: requireText(row, "meter_id", FLAGS_FILE),
      rule,
      severity: asSeverity(requireText(row, "severity", FLAGS_FILE), `${FLAGS_FILE} ${row.flag_id ?? ""}`),
      message: row.message ?? "",
      nightsInARow: Math.max(1, Math.round(optionalNumber(row, "nights_in_a_row") ?? 1)),
      firstFlaggedNight: row.first_flagged_night || night,
      supplyC: optionalNumber(row, "supply_c"),
      returnC: optionalNumber(row, "return_c"),
      flowM3h: optionalNumber(row, "flow_m3h"),
      powerKw: optionalNumber(row, "power_kw"),
      coolingKwh: optionalNumber(row, "cooling_kwh"),
      volumeM3: optionalNumber(row, "volume_m3"),
    });
  }

  if (unknownRules.size > 0) {
    // Dropping them quietly would hide work; guessing a cause and an owner for
    // a rule nobody has written down would be worse.
    notes.push(
      `Not triaged: rule(s) ${[...unknownRules].sort().join(", ")} are not in the rule table. ` +
        `Add them to src/core/partB/rules.ts before this night's flags can be grouped.`,
    );
  }
  if (flags.length === 0) {
    throw new NightDataError(`${FLAGS_FILE} has no usable rows for ${night}`);
  }

  const meterTable = parseCsv(readFile(dir, METERS_FILE), METERS_FILE, [
    "meter_id", "building_id", "unit", "floor", "gateway_id", "installed",
    "typical_kwh_per_night",
  ]);
  const meters: MeterRow[] = meterTable.rows.map((row) => ({
    meterId: requireText(row, "meter_id", METERS_FILE),
    buildingId: requireText(row, "building_id", METERS_FILE),
    unit: row.unit ?? "",
    floor: optionalNumber(row, "floor") ?? 0,
    unitType: row.unit_type ?? "",
    gatewayId: row.gateway_id ?? "",
    installed: row.installed ?? "",
    typicalKwhPerNight: requireNumber(row, "typical_kwh_per_night", METERS_FILE),
  }));

  const readingTable = parseCsv(readFile(dir, READINGS_FILE), READINGS_FILE, [
    "meter_id", "night", "cooling_kwh",
  ]);
  const readings: ReadingRow[] = readingTable.rows.map((row) => ({
    meterId: requireText(row, "meter_id", READINGS_FILE),
    night: requireText(row, "night", READINGS_FILE),
    coolingKwh: optionalNumber(row, "cooling_kwh"),
    volumeM3: optionalNumber(row, "volume_m3"),
    flowM3h: optionalNumber(row, "flow_m3h"),
    powerKw: optionalNumber(row, "power_kw"),
    supplyC: optionalNumber(row, "supply_c"),
    returnC: optionalNumber(row, "return_c"),
  }));

  const buildingTable = parseCsv(readFile(dir, BUILDINGS_FILE), BUILDINGS_FILE, [
    "building_id", "meters_checked",
  ]);
  const buildings: BuildingRow[] = buildingTable.rows.map((row) => ({
    buildingId: requireText(row, "building_id", BUILDINGS_FILE),
    buildingName: row.building_name || requireText(row, "building_id", BUILDINGS_FILE),
    floors: optionalNumber(row, "floors") ?? 0,
    metersChecked: requireNumber(row, "meters_checked", BUILDINGS_FILE),
  }));

  const calloutTable = parseCsv(readFile(dir, CALLOUTS_FILE), CALLOUTS_FILE, [
    "building_id", "rule", "meters_flagged",
  ]);
  const callouts: CalloutRow[] = [];
  for (const row of calloutTable.rows) {
    const rule = requireText(row, "rule", CALLOUTS_FILE);
    if (!isRuleId(rule)) continue;
    const rowNight: string = row.night || night;
    if (rowNight !== night) continue;
    callouts.push({
      night: rowNight,
      buildingId: requireText(row, "building_id", CALLOUTS_FILE),
      buildingName: row.building_name || requireText(row, "building_id", CALLOUTS_FILE),
      rule,
      metersFlagged: requireNumber(row, "meters_flagged", CALLOUTS_FILE),
      metersChecked: optionalNumber(row, "meters_checked") ?? 0,
      line: row.line ?? "",
    });
  }

  const tariff = readTariff(dir);

  return { night, dir, flags, meters, readings, buildings, callouts, tariff, notes };
}

export { CsvError };
