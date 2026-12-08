import { SHARED_CAUSE_MIN_METERS } from "./grouping.ts";
import { isCatchUp } from "./money.ts";
import { ruleInfo, severityRank } from "./rules.ts";
import { formatNight, formatNightRange } from "./wording.ts";
import type {
  Confidence,
  GroupMoney,
  MeterCase,
  Owner,
  RuleId,
  SharedCause,
  Urgency,
} from "./types.ts";

/**
 * Step 4 of the triage: cause, confidence, owner and urgency.
 *
 * Each of the four comes from the rule table in rules.ts plus what the night's
 * numbers say about this particular group. None of it is a judgement call made
 * at run time by a model, which is what makes "we cannot tell" possible: the
 * code can see when two signals disagree, whereas a model asked for a cause
 * will almost always produce one.
 */

/** At or above this share of a building's meters, a fault is building-wide. */
export const BUILDING_WIDE_PCT = 10;
/** Nights of sane supply/return before the flag that make "wired wrong at
 *  installation" an impossible explanation. */
export const NORMAL_HISTORY_NIGHTS = 3;

export interface GroupContext {
  rule: RuleId;
  members: MeterCase[];
  sharedCause: SharedCause;
  calloutMatched: boolean;
  buildingMetersChecked: number;
}

function signatureShared(members: MeterCase[]): boolean {
  const signatures = members.map((m) => m.signature).filter((s): s is string => s !== null);
  return signatures.length > 1 && new Set(signatures).size === 1;
}

function reachPct(members: MeterCase[], buildingMetersChecked: number): number {
  if (buildingMetersChecked <= 0) return 0;
  return (members.length / buildingMetersChecked) * 100;
}

function isBuildingWide(ctx: GroupContext): boolean {
  return (
    ctx.calloutMatched ||
    (ctx.members.length >= SHARED_CAUSE_MIN_METERS &&
      reachPct(ctx.members, ctx.buildingMetersChecked) >= BUILDING_WIDE_PCT)
  );
}

/**
 * Which team owns the job. Follows Appendix 1's "usually fixed by" column,
 * with the three exceptions the data forces: a T3 across a building is the
 * plant, not the flats; the same R1 loss on several meters is the pipeline,
 * not the meters; and a U1 nobody can explain is a billing check, not a visit.
 */
export function ownerFor(args: {
  rule: RuleId;
  meterCount: number;
  signatureShared: boolean;
  buildingWide: boolean;
}): Owner {
  const { rule, meterCount, buildingWide } = args;

  if (rule === "T3") return buildingWide ? "plant_operator" : "site_team";
  if (rule === "R1") return args.signatureShared && meterCount > 1 ? "developer" : "site_team";
  if (rule === "U1") return "billing_team";
  return ruleInfo(rule).defaultOwner;
}

export function ownerForSingleton(item: MeterCase): Owner {
  return ownerFor({
    rule: item.primaryRule,
    meterCount: 1,
    signatureShared: false,
    buildingWide: false,
  });
}

/**
 * Urgency, scored in code so that two groups with the same shape always get the
 * same answer. Money, reach and severity each contribute; a problem that has
 * been running for days gets one more point.
 *
 *   money      AED 100+/night 3 | AED 25+ 2 | anything 1 | none 0
 *   reach      dashboard call-out 4 | 10%+ of the building 3 | 3+ meters 2 | 2 meters 1 | 0
 *   severity   High 2 | Medium 1 | Low 0
 *   duration   5+ nights in a row +1
 *
 *   6+ today | 4-5 this week | 2-3 scheduled | 0-1 monitor
 *
 * A building-wide T3 scores nothing on money and still comes out as "today":
 * twenty flats are being under-cooled, and that is the point of scoring reach
 * separately from AED.
 */
export function scoreUrgency(ctx: GroupContext, money: GroupMoney): {
  urgency: Urgency;
  reason: string;
} {
  const perNight = money.aedPerNight;
  const moneyPoints = perNight >= 100 ? 3 : perNight >= 25 ? 2 : perNight > 0 ? 1 : 0;

  const pct = reachPct(ctx.members, ctx.buildingMetersChecked);
  const reachPoints = ctx.calloutMatched
    ? 4
    : pct >= BUILDING_WIDE_PCT
      ? 3
      : ctx.members.length >= SHARED_CAUSE_MIN_METERS
        ? 2
        : ctx.members.length >= 2
          ? 1
          : 0;

  const worst = ctx.members.reduce(
    (best, m) => (severityRank(m.primarySeverity) > best ? severityRank(m.primarySeverity) : best),
    0,
  );
  const severityPoints = Math.max(0, worst - 1);

  const longestRun = ctx.members.reduce((best, m) => Math.max(best, m.nightsInARow), 0);
  const durationPoints = longestRun >= 5 ? 1 : 0;

  const total = moneyPoints + reachPoints + severityPoints + durationPoints;
  const urgency: Urgency =
    total >= 6 ? "today" : total >= 4 ? "this_week" : total >= 2 ? "scheduled" : "monitor";

  return {
    urgency,
    reason:
      `score ${total}: money ${moneyPoints} (AED ${perNight.toFixed(2)}/night), ` +
      `reach ${reachPoints} (${ctx.members.length} meter(s), ${pct.toFixed(1)}% of the building), ` +
      `severity ${severityPoints}, running ${longestRun} night(s) ${durationPoints}`,
  };
}

interface WorkedBefore {
  evidence: string;
  ruledOut: string;
  nights: string[];
}

/**
 * Did every meter in this group measure correctly before it was first flagged?
 * Which history counts depends on what the rule blames: a crossed pair of
 * temperature sensors is disproved by weeks of a sane temperature difference, a
 * flow sensor fitted backwards by weeks of forward flow.
 */
export function workedCorrectlyBefore(ctx: GroupContext): WorkedBefore | null {
  const evidence = ruleInfo(ctx.rule).installationEvidence;
  if (evidence === null || ctx.members.length === 0) return null;

  const settled =
    evidence === "flow"
      ? ctx.members.filter(
          (m) => m.priorFlowNightsSeen > 0 && m.priorForwardFlowNights >= NORMAL_HISTORY_NIGHTS,
        )
      : ctx.members.filter(
          (m) => m.priorNightsSeen > 0 && m.priorNormalNights >= NORMAL_HISTORY_NIGHTS,
        );

  if (settled.length !== ctx.members.length) return null;

  const nights = [...new Set(ctx.members.map((m) => m.firstFlaggedNight))].sort();
  const shortest = Math.min(
    ...settled.map((m) => (evidence === "flow" ? m.priorForwardFlowNights : m.priorNormalNights)),
  );

  const subject = ctx.members.length === 1 ? "This meter" : "These meters";
  const first = nights[0] ?? "";

  return {
    evidence:
      evidence === "flow"
        ? `${subject} ran water the right way through the meter for at least ${shortest} ` +
          `nights before ${formatNight(first)}`
        : `${subject} read a normal temperature difference for at least ${shortest} ` +
          `nights before ${formatNight(first)}`,
    ruledOut: ruleInfo(ctx.rule).usualCause,
    nights,
  };
}

export interface Assessment {
  cause: string;
  confidence: Confidence;
  confidenceReason: string;
  owner: Owner;
  urgency: Urgency;
  urgencyReason: string;
  notes: string[];
}

export function assessGroup(ctx: GroupContext, money: GroupMoney): Assessment {
  const info = ruleInfo(ctx.rule);
  const buildingWide = isBuildingWide(ctx);
  const shared = signatureShared(ctx.members);
  const notes: string[] = [];

  let cause = `Usual cause for ${ctx.rule}: ${info.usualCause}.`;
  let confidence: Confidence = info.defaultConfidence;
  let confidenceReason = `${ctx.rule} has one well-understood cause in the rule table.`;

  if (ctx.rule === "T3") {
    if (buildingWide) {
      cause =
        `The central plant is sending chilled water too warm to this building. ` +
        `The meters are reporting correctly; the flats are simply not getting the cooling.`;
      confidence = "high";
      confidenceReason =
        `${ctx.members.length} meters across ${new Set(ctx.members.map((m) => m.floor)).size} ` +
        `floors are all seeing warm supply water, which no single sensor can cause.`;
    } else {
      cause = `A supply temperature sensor on this meter is reading too warm.`;
      confidence = "medium";
      confidenceReason =
        `Only this meter sees warm supply water, so the sensor is the likely cause, ` +
        `but a local pipework problem would look the same.`;
    }
  }

  if (ctx.rule === "R1") {
    if (shared && ctx.members.length > 1) {
      cause =
        `Every meter in this group lost exactly the same amount, on different gateways. ` +
        `That points at the reading pipeline, not at the meters.`;
      confidence = "high";
      confidenceReason = `An identical loss on unrelated meters is not a coincidence.`;
    } else {
      cause = `The meter was replaced, or the wrong register was read.`;
      confidence = "cannot_tell";
      confidenceReason =
        `Both causes produce exactly this reading. The old and new register values ` +
        `have to be read on site to tell them apart.`;
    }
  }

  if (ctx.rule === "E1" && ctx.members.every((m) => m.recentlyInstalled)) {
    cause =
      `These meters were installed within the last 60 days and have never counted energy. ` +
      `Commissioning looks unfinished: temperature sensors not fitted, swapped, or not wired in.`;
    confidence = "high";
    confidenceReason = `Water is passing and the energy register has never moved off zero.`;
  }

  if (ctx.rule === "U2") {
    const gateways = new Set(ctx.members.map((m) => m.gatewayId).filter((g) => g !== ""));
    if (gateways.size === 1 && ctx.members.length > 1) {
      const gateway = [...gateways][0] ?? "";
      cause =
        `Every meter behind gateway ${gateway} is returning the same six values night after ` +
        `night. The gateway is resending stored readings; the meters themselves may be fine.`;
      confidence = "high";
      confidenceReason = `One gateway, every meter behind it frozen, nothing else in the building affected.`;
    } else {
      cause = `The reading software is resending stored values, or the meter stopped updating.`;
      confidence = "medium";
      confidenceReason = `The meters do not share a gateway, so the common point is not obvious.`;
    }
  }

  if (ctx.rule === "T2") {
    cause =
      `Return water is reading colder than supply, which is physically impossible while ` +
      `the flats are being cooled. The usual explanation is swapped sensors or a meter ` +
      `left in heating mode.`;
  }

  if (ctx.rule === "U1") {
    const catchUp = ctx.members.filter((m) => isCatchUp(m));
    const unexplained = ctx.members.filter((m) => !isCatchUp(m));
    if (unexplained.length === 0) {
      cause =
        `Nights were missed and the meter caught up in one reading. Spread over the nights ` +
        `it covers, the use is normal and the bill is right.`;
      confidence = "high";
      confidenceReason = `The reading gap explains the whole of the jump.`;
    } else {
      // A U1 group can hold both kinds. Saying "no missed readings" about all
      // of them when some did miss nights would be the summary lying quietly.
      const mixed =
        catchUp.length > 0
          ? `${catchUp.length} of these (${catchUp.map((m) => m.meterId).join(", ")}) caught up ` +
            `after missed nights and bill correctly. `
          : "";
      cause =
        `${mixed}${unexplained.length} meter(s) jumped well above the unit's usual night with ` +
        `no missed readings to explain it. Real heavy use and a meter error look the same from here.`;
      confidence = "cannot_tell";
      confidenceReason = `Nothing in these files separates a hot night in a full flat from a faulty meter.`;
      notes.push(
        `Check Dashboard 1 for missed nights on ` +
          `${unexplained.map((m) => m.meterId).join(", ")} before raising a credit or a visit.`,
      );
    }
  }

  // A rule whose usual cause is how the meter was fitted cannot explain a meter
  // that measured correctly for weeks first. When the history says that, the
  // honest answer is that something changed recently and this data does not say
  // what - not the textbook cause repeated with confidence.
  // Said as what the history shows, not as a verdict on the textbook cause.
  // "X cannot be the cause" is a stronger claim than a fortnight of readings
  // can carry, and it is the kind of sentence an engineer is right to argue
  // with; "it was not there from installation" is exactly what we can see.
  const worked = workedCorrectlyBefore(ctx);
  if (worked !== null) {
    const changed = formatNightRange(worked.nights);
    confidence = "cannot_tell";
    confidenceReason =
      `${worked.evidence}, so this was not there from installation: something changed ` +
      `around ${changed}, and this data does not say what.`;
    notes.push(
      `Ask the site team what work was done around ${changed} before booking the usual repair.`,
    );
  }

  const owner = ownerFor({
    rule: ctx.rule,
    meterCount: ctx.members.length,
    signatureShared: shared,
    buildingWide,
  });

  if (ctx.rule === "U2" && owner === "developer") {
    notes.push(`Developer first. If the pipeline is clean, hand it to the site team.`);
  }

  if (ctx.sharedCause === "none" && ctx.members.length > 1) {
    notes.push(
      `These are separate faults that happen to share a building and a rule: one visit, ` +
        `${ctx.members.length} separate repairs.`,
    );
  }

  const scored = scoreUrgency(ctx, money);

  return {
    cause,
    confidence,
    confidenceReason,
    owner,
    urgency: scored.urgency,
    urgencyReason: scored.reason,
    notes,
  };
}
