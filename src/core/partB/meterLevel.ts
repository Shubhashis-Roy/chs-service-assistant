import { ruleInfo, severityRank } from "./rules.ts";
import type {
  AlsoFlagged,
  FlagRow,
  MeterCase,
  MeterRow,
  NightData,
  ReadingRow,
  RuleId,
} from "./types.ts";

/**
 * Step 1 of the triage: one row per meter, not one per flag.
 *
 * A meter that breaks several rules has one row per rule in reading_flag.csv.
 * Sending three work orders to the same apartment for one broken sensor is the
 * failure this merge exists to prevent, and it is also what keeps the money
 * honest: each meter is priced once, from its primary rule.
 */

export const RECENTLY_INSTALLED_DAYS = 60;

const DAY_MS = 86_400_000;

export function daysBetween(fromIso: string, toIso: string): number | null {
  const from = Date.parse(fromIso);
  const to = Date.parse(toIso);
  if (Number.isNaN(from) || Number.isNaN(to)) return null;
  return Math.round((to - from) / DAY_MS);
}

/**
 * The headline rule for a meter: worst severity first, then the rule that says
 * the most about what happened (R3 over R2 over R1; T2 over the E5/F2 it
 * causes; E1 over E3). Ties fall back to the flag id so the result is stable.
 */
export function pickPrimary(flags: FlagRow[]): FlagRow {
  const sorted = [...flags].sort((a, b) => {
    const bySeverity = severityRank(b.severity) - severityRank(a.severity);
    if (bySeverity !== 0) return bySeverity;

    const aExplainsB = ruleInfo(a.rule).explains.includes(b.rule);
    const bExplainsA = ruleInfo(b.rule).explains.includes(a.rule);
    if (aExplainsB !== bExplainsA) return aExplainsB ? -1 : 1;

    const bySpecificity = ruleInfo(b.rule).specificity - ruleInfo(a.rule).specificity;
    if (bySpecificity !== 0) return bySpecificity;

    return a.flagId.localeCompare(b.flagId);
  });
  const first = sorted[0];
  if (!first) throw new Error("pickPrimary called with no flags");
  return first;
}

/**
 * A fingerprint of the anomaly itself, used later to link meters that failed in
 * exactly the same way. Only defined where the rule produces a number that can
 * coincide by more than chance: two meters on different gateways losing the
 * same 450.0 kWh is a software bug, not two site visits.
 */
export function anomalySignature(
  rule: RuleId,
  increment: number | null,
  supplyC: number | null,
  returnC: number | null,
  coolingKwh: number | null,
): string | null {
  if (rule === "R1" && increment !== null && increment < 0) {
    return `R1 drop of ${Math.abs(increment).toFixed(1)} kWh`;
  }
  if (rule === "R3" && coolingKwh !== null) {
    return `R3 running total of ${coolingKwh.toFixed(1)} kWh`;
  }
  if (rule === "T2" && supplyC !== null && returnC !== null) {
    return `T2 offset of ${(returnC - supplyC).toFixed(1)} C`;
  }
  return null;
}

interface History {
  tonight: ReadingRow | null;
  previous: ReadingRow | null;
  priorNightsSeen: number;
  priorNormalNights: number;
  priorFlowNightsSeen: number;
  priorForwardFlowNights: number;
}

function historyFor(rows: ReadingRow[], night: string, firstFlaggedNight: string): History {
  const sorted = [...rows].sort((a, b) => a.night.localeCompare(b.night));
  const tonight = sorted.find((row) => row.night === night) ?? null;
  const before = sorted.filter((row) => row.night < night);
  const previous = before.length > 0 ? (before[before.length - 1] ?? null) : null;

  // "Normal" here means only that the meter measured the right way round: the
  // water came back warmer than it went in, and it ran forwards through the
  // body. It is the one check that tells a meter fitted wrong at installation
  // apart from one that worked for weeks and then changed.
  const prior = sorted.filter((row) => row.night < firstFlaggedNight);
  const measured = prior.filter((row) => row.supplyC !== null && row.returnC !== null);
  const normal = measured.filter((row) => (row.returnC ?? 0) - (row.supplyC ?? 0) > 0);
  const flowed = prior.filter((row) => row.flowM3h !== null);
  const forward = flowed.filter((row) => (row.flowM3h ?? 0) > 0);

  return {
    tonight,
    previous,
    priorNightsSeen: measured.length,
    priorNormalNights: normal.length,
    priorFlowNightsSeen: flowed.length,
    priorForwardFlowNights: forward.length,
  };
}

export function buildMeterCases(data: NightData): MeterCase[] {
  const byMeter = new Map<string, FlagRow[]>();
  for (const flag of data.flags) {
    const list = byMeter.get(flag.meterId);
    if (list) list.push(flag);
    else byMeter.set(flag.meterId, [flag]);
  }

  const meterById = new Map(data.meters.map((row) => [row.meterId, row]));

  const readingsByMeter = new Map<string, ReadingRow[]>();
  for (const row of data.readings) {
    const list = readingsByMeter.get(row.meterId);
    if (list) list.push(row);
    else readingsByMeter.set(row.meterId, [row]);
  }

  const cases: MeterCase[] = [];

  for (const [meterId, flags] of byMeter) {
    const primary = pickPrimary(flags);
    const register: MeterRow | undefined = meterById.get(meterId);

    const alsoFlagged: AlsoFlagged[] = flags
      .filter((flag) => flag.flagId !== primary.flagId)
      .map((flag) => ({
        rule: flag.rule,
        severity: flag.severity,
        message: flag.message,
        explainedByPrimary: ruleInfo(primary.rule).explains.includes(flag.rule),
      }));

    const history = historyFor(
      readingsByMeter.get(meterId) ?? [],
      data.night,
      primary.firstFlaggedNight,
    );

    // Tonight's running total: the readings file if we have it, otherwise the
    // value carried on the flag row itself.
    const tonightKwh = history.tonight?.coolingKwh ?? primary.coolingKwh;
    const previousKwh = history.previous?.coolingKwh ?? null;
    const gapDays =
      history.previous === null ? null : daysBetween(history.previous.night, data.night);
    const gapNights = gapDays !== null && gapDays > 0 ? gapDays : 1;

    const incrementKwh =
      tonightKwh !== null && previousKwh !== null ? tonightKwh - previousKwh : null;
    const incrementPerNight = incrementKwh === null ? null : incrementKwh / gapNights;

    const daysSinceInstall = register?.installed
      ? daysBetween(register.installed, data.night)
      : null;

    cases.push({
      meterId,
      buildingId: primary.buildingId,
      buildingName: primary.buildingName,
      unit: primary.unit || register?.unit || "",
      floor: register?.floor ?? primary.floor,
      unitType: register?.unitType ?? "",
      gatewayId: register?.gatewayId ?? "",
      installed: register?.installed ?? "",
      night: data.night,

      primaryRule: primary.rule,
      primarySeverity: primary.severity,
      primaryMessage: primary.message,
      alsoFlagged,

      nightsInARow: primary.nightsInARow,
      firstFlaggedNight: primary.firstFlaggedNight,

      typicalKwhPerNight: register?.typicalKwhPerNight ?? 0,

      previousNight: history.previous?.night ?? null,
      gapNights,
      incrementKwh,
      incrementPerNight,

      daysSinceInstall,
      recentlyInstalled: daysSinceInstall !== null && daysSinceInstall <= RECENTLY_INSTALLED_DAYS,
      priorNightsSeen: history.priorNightsSeen,
      priorNormalNights: history.priorNormalNights,
      priorFlowNightsSeen: history.priorFlowNightsSeen,
      priorForwardFlowNights: history.priorForwardFlowNights,
      signature: anomalySignature(
        primary.rule,
        incrementKwh,
        primary.supplyC ?? history.tonight?.supplyC ?? null,
        primary.returnC ?? history.tonight?.returnC ?? null,
        tonightKwh,
      ),
    });
  }

  cases.sort((a, b) => a.meterId.localeCompare(b.meterId));
  return cases;
}
