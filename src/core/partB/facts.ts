import { round2 } from "./money.ts";
import { ruleInfo } from "./rules.ts";
import type { TriageGroup, TriageReport } from "./types.ts";

/**
 * Step 2, part 1: the fact packet.
 *
 * Everything the model is allowed to know about a group, and nothing else. It
 * is built from the finished report, so every field in it was produced by the
 * code in Step 1: a rule from the table, a figure from the CSVs, a cause the
 * rule table chose. The packet is also what the checker in textCheck.ts
 * measures the model's prose against - an identifier or a number that is not
 * in here did not come from the data, whatever it looks like.
 *
 * Every figure is rounded the way the report rounds it. A packet carrying
 * 1622.749999999994 invites the model to copy the first two decimals and write
 * 1622.74, which then disagrees with the 1622.75 in the table underneath it.
 * The model should see exactly the figure a person will read.
 */

/** null stays null: "no figure" is not the same answer as "zero". */
function money(value: number | null): number | null {
  return value === null ? null : round2(value);
}

export interface MeterFact {
  meter_id: string;
  unit: string;
  floor: number;
  gateway_id: string;
  installed: string;
  typical_kwh_per_night: number;
  nights_in_a_row: number;
  first_flagged_night: string;
  gap_nights: number;
  increment_kwh: number | null;
  increment_per_night: number | null;
  days_since_install: number | null;
  recently_installed: boolean;
  also_flagged: string[];
}

export interface GroupFacts {
  group_id: string;
  building_id: string;
  building_name: string;
  floors: number[];
  meter_count: number;
  meters: MeterFact[];
  rule: string;
  rule_in_plain_words: string;
  severity: string;
  usual_cause_from_the_rule_table: string;
  shared_cause: string;
  why_these_meters_are_together: string[];
  dashboard_callout_note: string | null;
  cause_decided_by_code: string;
  confidence: string;
  confidence_reason: string;
  owner: string;
  urgency: string;
  urgency_reason: string;
  currency: string;
  bill_direction: string;
  aed_per_night: number;
  aed_total: number;
  aed_if_billed_unchecked: number | null;
  how_the_money_was_worked_out: string[];
  notes: string[];
}

export interface NightFacts {
  night: string;
  flag_rows: number;
  meters: number;
  jobs: number;
  no_action_flags: number;
  currency: string;
  bill_held: { aed_per_night: number; aed_total: number; jobs: number; meters: number };
  bill_too_low: { aed_per_night: number; aed_total: number; jobs: number; meters: number };
  bill_too_high: { aed_per_night: number; aed_total: number; jobs: number; meters: number };
  no_bill_effect_jobs: number;
  aed_if_billed_unchecked: number | null;
  jobs_due_today: number;
  top_jobs: { group_id: string; building_name: string; rule: string; meter_count: number; urgency: string }[];
  buildings: string[];
}

/** The most urgent handful, so the paragraph can name what the morning is about. */
const TOP_JOBS_IN_PACKET = 5;

export function groupFacts(group: TriageGroup, report: TriageReport): GroupFacts {
  const byId = new Map(report.meters.map((item) => [item.meterId, item]));
  const meters: MeterFact[] = group.meterIds.flatMap((id) => {
    const item = byId.get(id);
    if (item === undefined) return [];
    return [{
      meter_id: item.meterId,
      unit: item.unit,
      floor: item.floor,
      gateway_id: item.gatewayId,
      installed: item.installed,
      typical_kwh_per_night: item.typicalKwhPerNight,
      nights_in_a_row: item.nightsInARow,
      first_flagged_night: item.firstFlaggedNight,
      gap_nights: item.gapNights,
      // kWh, not money, but the same float noise and the same truncation risk.
      increment_kwh: money(item.incrementKwh),
      increment_per_night: money(item.incrementPerNight),
      days_since_install: item.daysSinceInstall,
      recently_installed: item.recentlyInstalled,
      also_flagged: item.alsoFlagged.map((other) => `${other.rule}: ${other.message}`),
    }];
  });

  return {
    group_id: group.id,
    building_id: group.buildingId,
    building_name: group.buildingName,
    floors: group.floors,
    meter_count: group.meterCount,
    meters,
    rule: group.rule,
    rule_in_plain_words: ruleInfo(group.rule).plain,
    severity: group.severity,
    usual_cause_from_the_rule_table: ruleInfo(group.rule).usualCause,
    shared_cause: group.sharedCause,
    why_these_meters_are_together: group.links,
    dashboard_callout_note: group.calloutNote,
    cause_decided_by_code: group.cause,
    confidence: group.confidence,
    confidence_reason: group.confidenceReason,
    owner: group.owner,
    urgency: group.urgency,
    urgency_reason: group.urgencyReason,
    currency: report.tariff.currency,
    bill_direction: group.money.direction,
    aed_per_night: round2(group.money.aedPerNight),
    aed_total: round2(group.money.aedTotal),
    aed_if_billed_unchecked: money(group.money.aedIfBilledUnchecked),
    how_the_money_was_worked_out: group.money.basis,
    notes: group.notes,
  };
}

export function nightFacts(report: TriageReport): NightFacts {
  const totals = report.totals;
  const bucket = (key: "held" | "too_low" | "too_high") => ({
    aed_per_night: round2(totals.byDirection[key].aedPerNight),
    aed_total: round2(totals.byDirection[key].aedTotal),
    jobs: totals.byDirection[key].groups,
    meters: totals.byDirection[key].meters,
  });

  return {
    night: report.night,
    flag_rows: totals.flagRows,
    meters: totals.meters,
    jobs: totals.groups,
    no_action_flags: totals.infoNotes,
    currency: report.tariff.currency,
    bill_held: bucket("held"),
    bill_too_low: bucket("too_low"),
    bill_too_high: bucket("too_high"),
    no_bill_effect_jobs: totals.noBillEffectGroups,
    aed_if_billed_unchecked: money(totals.aedIfBilledUnchecked),
    jobs_due_today: report.groups.filter((group) => group.urgency === "today").length,
    top_jobs: report.groups.slice(0, TOP_JOBS_IN_PACKET).map((group) => ({
      group_id: group.id,
      building_name: group.buildingName,
      rule: group.rule,
      meter_count: group.meterCount,
      urgency: group.urgency,
    })),
    buildings: [...new Set(report.groups.map((group) => group.buildingName))],
  };
}
