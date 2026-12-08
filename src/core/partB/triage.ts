import type { RunLogger } from "../shared/logger.ts";
import { assessGroup, ownerForSingleton } from "./assess.ts";
import { buildComponents } from "./grouping.ts";
import { loadNight } from "./load.ts";
import { buildMeterCases } from "./meterLevel.ts";
import { outcomeKey, priceMeter, sumMoney } from "./money.ts";
import type {
  BillDirection,
  DirectionTotal,
  InfoNote,
  MeterCase,
  MeterMoney,
  NightData,
  TriageGroup,
  TriageReport,
  Urgency,
} from "./types.ts";
import { draftWorkOrder } from "./workOrders.ts";

/**
 * The whole of Part B's triage, in order: read the night, merge the flags per
 * meter, group them, price them, name a cause and an owner, draft the work
 * orders, rank. Every step is deterministic, so two runs over the same files
 * produce the same report, and a figure in the summary can always be traced to
 * a row in a CSV.
 */

/**
 * What the summary says about a flag that needs nothing done. Keyed by the
 * sub-cause the pricing worked out, so a new no-action case is one entry here
 * rather than a special case in the report.
 */
const NO_ACTION_DETAIL: Record<string, string> = {
  catch_up:
    `Nights were missed and the meter caught up in one reading. Spread over the nights it ` +
    `covers, the use is normal: the bill is right and nobody needs to visit.`,
};

const URGENCY_RANK: Record<Urgency, number> = {
  today: 4,
  this_week: 3,
  scheduled: 2,
  monitor: 1,
};

export interface TriageOptions {
  dir: string;
  logger: RunLogger;
  now?: Date;
}

function assumptionsFor(data: NightData): string[] {
  return [
    `Tariff: ${data.tariff.currency} ${data.tariff.perKwh} per kWh, from ${data.tariff.label}.`,
    `Baseline for every estimate is meters.csv typical_kwh_per_night. The "usual" quoted ` +
      `inside a flag message can differ from it; the column is used because it is the one ` +
      `we can read again tomorrow.`,
    `One night's use is tonight's cooling_kwh minus the previous reading we hold. Where ` +
      `nights were missed, the gap is carried and the increment is spread over it before ` +
      `being compared with the typical night.`,
    `"Total so far" is one night's figure multiplied by nights_in_a_row. That is ` +
      `deliberately conservative: it assumes the loss has been flat since the problem began, ` +
      `and it ignores anything before the first flagged night.`,
    `Each meter is priced once, from its primary rule, so a meter that broke three rules ` +
      `is not counted three times.`,
    `High severity means the reading cannot be trusted, so the bill is held or estimated: ` +
      `the AED shown is revenue not yet billed, not revenue lost.`,
    `Flags with no bill effect are still ranked for urgency; they are listed after the ` +
      `ones that move money.`,
    `All arithmetic is done in code. No model produced, rounded or restated any figure here.`,
  ];
}

export function runTriage(options: TriageOptions): TriageReport {
  const { dir, logger } = options;
  const generatedAt = (options.now ?? new Date()).toISOString();

  logger.log("triage_start", { dir });

  const data = loadNight(dir);
  logger.log("triage_loaded", {
    night: data.night,
    flagRows: data.flags.length,
    meters: data.meters.length,
    readings: data.readings.length,
    callouts: data.callouts.length,
    notes: data.notes,
  });

  const cases = buildMeterCases(data);
  const caseById = new Map(cases.map((item) => [item.meterId, item]));
  logger.log("triage_meters_merged", {
    flagRows: data.flags.length,
    meters: cases.length,
    multiRuleMeters: cases.filter((item) => item.alsoFlagged.length > 0).length,
  });

  // Price first: what a flag costs, and which arm of its rule it fell down, is
  // part of what decides whether two meters belong in the same job at all.
  const money: MeterMoney[] = cases.map((item) => priceMeter(item, data.tariff));
  const moneyByMeter = new Map(money.map((part) => [part.meterId, part]));
  const outcomeOf = (item: MeterCase): string => {
    const part = moneyByMeter.get(item.meterId);
    return part === undefined ? "unpriced" : outcomeKey(part);
  };

  const { components, calloutChecks } = buildComponents(cases, data.callouts, {
    ownerForSingleton,
    outcomeOf,
  });
  logger.log("triage_grouped", {
    groups: components.length,
    calloutChecks,
  });

  const metersChecked = new Map(data.buildings.map((b) => [b.buildingId, b.metersChecked]));
  const idCounters = new Map<string, number>();
  const groups: TriageGroup[] = [];
  const infoNotes: InfoNote[] = [];

  for (const component of components) {
    const members = component.meterIds
      .map((id) => caseById.get(id))
      .filter((item): item is MeterCase => item !== undefined);
    if (members.length === 0) continue;

    const parts = members
      .map((item) => moneyByMeter.get(item.meterId))
      .filter((part): part is MeterMoney => part !== undefined);
    const groupMoney = sumMoney(parts);

    const base = `${component.buildingId}-${component.rule}`;

    // Nothing to fix and nobody to send: it goes in the summary as a line, not
    // as a work order a person has to read and approve.
    if (parts.length > 0 && parts.every((part) => !part.requiresAction)) {
      const seq = (idCounters.get(base) ?? 0) + 1;
      idCounters.set(base, seq);
      infoNotes.push({
        id: `${base}-info-${seq}`,
        buildingId: component.buildingId,
        buildingName: component.buildingName,
        rule: component.rule,
        meterIds: members.map((m) => m.meterId),
        meterCount: members.length,
        headline: "Bill OK, no action",
        detail:
          NO_ACTION_DETAIL[groupMoney.subCause] ??
          `The night's own readings explain this flag and the bill is right.`,
        basis: groupMoney.basis,
      });
      continue;
    }

    const ctx = {
      rule: component.rule,
      members,
      sharedCause: component.sharedCause,
      calloutMatched: data.callouts.some(
        (c) => c.buildingId === component.buildingId && c.rule === component.rule,
      ),
      buildingMetersChecked: metersChecked.get(component.buildingId) ?? 0,
    };
    const assessment = assessGroup(ctx, groupMoney);

    const signatures = members.map((m) => m.signature).filter((s): s is string => s !== null);
    const sharedSignature = signatures.length > 1 && new Set(signatures).size === 1;

    const seq = (idCounters.get(base) ?? 0) + 1;
    idCounters.set(base, seq);

    groups.push({
      id: `${base}-${seq}`,
      kind: component.sharedCause === "none" ? "separate_faults_one_visit" : "shared_cause",
      sharedCause: component.sharedCause,
      buildingId: component.buildingId,
      buildingName: component.buildingName,
      rule: component.rule,
      severity: members[0]?.primarySeverity ?? "Medium",
      meterIds: members.map((m) => m.meterId),
      meterCount: members.length,
      floors: [...new Set(members.map((m) => m.floor))].sort((a, b) => a - b),
      links: component.links,
      calloutNote: component.calloutNote,
      cause: assessment.cause,
      confidence: assessment.confidence,
      confidenceReason: assessment.confidenceReason,
      owner: assessment.owner,
      urgency: assessment.urgency,
      urgencyReason: assessment.urgencyReason,
      nightsRunning: members.reduce((longest, m) => Math.max(longest, m.nightsInARow), 0),
      money: groupMoney,
      notes: assessment.notes,
      causeText: null,
      textSource: "template",
      ai_title_unused: null,
      textNotes: [],
      workOrder: draftWorkOrder({
        buildingName: component.buildingName,
        rule: component.rule,
        owner: assessment.owner,
        urgency: assessment.urgency,
        members,
        money: groupMoney,
        tariff: data.tariff,
        sharedCause: component.sharedCause,
        sharedSignature,
        cause: assessment.cause,
      }),
      rank: 0,
    });
  }

  // Money first, because that is what the morning meeting is deciding about.
  // Groups that cost nothing still carry an urgency, so they are sorted by it
  // rather than dropped to the bottom in an arbitrary order.
  const withMoney = groups.filter((g) => g.money.aedTotal > 0);
  const withoutMoney = groups.filter((g) => g.money.aedTotal <= 0);

  withMoney.sort(
    (a, b) =>
      b.money.aedTotal - a.money.aedTotal ||
      URGENCY_RANK[b.urgency] - URGENCY_RANK[a.urgency] ||
      b.meterCount - a.meterCount ||
      a.id.localeCompare(b.id),
  );
  withoutMoney.sort(
    (a, b) =>
      URGENCY_RANK[b.urgency] - URGENCY_RANK[a.urgency] ||
      b.meterCount - a.meterCount ||
      a.id.localeCompare(b.id),
  );

  const ranked = [...withMoney, ...withoutMoney];
  ranked.forEach((group, index) => {
    group.rank = index + 1;
  });

  const emptyTotal = (): DirectionTotal => ({
    aedPerNight: 0,
    aedTotal: 0,
    groups: 0,
    meters: 0,
  });
  const byDirection: Record<BillDirection, DirectionTotal> = {
    held: emptyTotal(),
    too_low: emptyTotal(),
    too_high: emptyTotal(),
    none: emptyTotal(),
  };
  for (const group of ranked) {
    const bucket = byDirection[group.money.direction];
    bucket.aedPerNight += group.money.aedPerNight;
    bucket.aedTotal += group.money.aedTotal;
    bucket.groups += 1;
    bucket.meters += group.meterCount;
  }

  const uncheckedGroups = ranked.filter((g) => g.money.aedIfBilledUnchecked !== null);

  const report: TriageReport = {
    night: data.night,
    generatedAt,
    runId: logger.runId,
    source: dir,
    tariff: data.tariff,
    assumptions: assumptionsFor(data),
    totals: {
      flagRows: data.flags.length,
      meters: cases.length,
      groups: ranked.length,
      infoNotes: infoNotes.length,
      noBillEffectGroups: byDirection.none.groups,
      byDirection,
      aedIfBilledUnchecked:
        uncheckedGroups.length > 0
          ? uncheckedGroups.reduce((sum, g) => sum + (g.money.aedIfBilledUnchecked ?? 0), 0)
          : null,
    },
    inputNotes: data.notes,
    // Step 1 produces every figure and every template. addAiText() may replace
    // the prose afterwards; it can never replace a number.
    text: {
      enabled: false,
      promptVersion: null,
      model: null,
      groupsAi: 0,
      groupsTemplate: ranked.length,
      summarySource: "template",
      summaryParagraph: null,
      calls: 0,
      corrections: 0,
      notes: [],
    },
    groups: ranked,
    infoNotes,
    meters: cases,
    money,
    calloutChecks,
  };

  logger.log("triage_priced", {
    byDirection,
    infoNotes: infoNotes.length,
    aedIfBilledUnchecked: report.totals.aedIfBilledUnchecked,
  });

  return report;
}
