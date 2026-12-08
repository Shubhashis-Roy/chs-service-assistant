import { round2 } from "./money.ts";
import type {
  BillDirection,
  MeterMoney,
  Tariff,
  TextStats,
  TriageGroup,
  Urgency,
} from "./types.ts";

/**
 * The sentences a reviewer actually reads.
 *
 * Two kinds of text get built here, and both exist because the honest internal
 * version is unreadable at seven in the morning:
 *
 *  - why a job has the urgency it has. The score behind it is kept, because it
 *    is how the answer is defended, but "score 5: money 3, reach 0, severity 1"
 *    tells a site engineer nothing about their day.
 *  - why a work order is in the standard wording rather than the model's. A
 *    reviewer needs to know the sentence in front of them was not written by
 *    the model; they do not need a provider's JSON, an exception name or an
 *    HTTP status, none of which they can act on. That detail stays in
 *    triage.json and the run log, where whoever is debugging the run will look.
 */

/** The one line shown when the AI pass ran but this job did not get its text. */
export const TEXT_FALLBACK_NOTE =
  "AI wording unavailable (AI service busy or check failed); standard wording used.";

const URGENCY_OPENING: Record<Urgency, string> = {
  today: "Today",
  this_week: "This week",
  scheduled: "Scheduled",
  monitor: "Monitor",
};

/** How the money reads in a sentence, not as a column heading. */
const DIRECTION_PHRASE: Record<BillDirection, string> = {
  held: "held off the bill",
  too_low: "too low",
  too_high: "too high",
  none: "",
};

function count(n: number, singular: string): string {
  return `${n} ${singular}${n === 1 ? "" : "s"}`;
}

/**
 * Why this job sits where it does, in one sentence, from the same facts the
 * score uses: what it costs a night, how far it reaches, how long it has run.
 */
export function urgencyLine(group: TriageGroup, currency: string): string {
  const opening = URGENCY_OPENING[group.urgency];
  const perNight = round2(group.money.aedPerNight);
  const nights = group.nightsRunning;

  const reach =
    perNight > 0
      ? `about ${currency} ${perNight.toFixed(2)} a night ` +
        `${DIRECTION_PHRASE[group.money.direction]} on ${count(group.meterCount, "meter")}`
      : group.meterCount > 1
        ? `no effect on the bill, but ${count(group.meterCount, "meter")} across ` +
          `${count(group.floors.length, "floor")} are affected`
        : `no effect on the bill, and 1 meter affected`;

  // One night is tonight, which is not worth a clause of its own.
  const running = nights > 1 ? `, running for ${count(nights, "night")}` : "";

  return `${opening}: ${reach}${running}.`;
}

/**
 * The note under a work order whose wording is not the model's. null when the
 * model wrote it, and null when there was no AI pass at all - "standard
 * wording" is only worth explaining when something else was expected.
 */
export function textSourceNote(group: TriageGroup, text: TextStats): string | null {
  if (group.textSource === "ai") return null;
  if (!text.enabled) return null;
  return TEXT_FALLBACK_NOTE;
}

/** One line on where the night's wording came from. No provider detail. */
export function textSummaryLine(text: TextStats): string {
  if (!text.enabled) {
    return `every work order below uses the standard wording (the AI pass was off).`;
  }

  const total = text.groupsAi + text.groupsTemplate;
  const paragraph = text.summarySource === "ai" ? " and the paragraph above" : "";
  const fallback =
    text.groupsTemplate > 0
      ? ` ${text.groupsTemplate} used the standard wording instead ` +
        `(AI service busy or check failed).`
      : "";

  return (
    `${text.groupsAi} of ${total} work orders written by the model${paragraph}.${fallback} ` +
    `Every figure is the program's own arithmetic, whoever wrote the words around it.`
  );
}

// --- dates -------------------------------------------------------------------

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

interface Parts {
  year: string;
  month: string;
  day: string;
}

function parts(iso: string): Parts | null {
  const match = ISO_DATE.exec(iso);
  if (match === null) return null;
  const month = MONTHS[Number(match[2]) - 1];
  if (month === undefined) return null;
  return { year: match[1] ?? "", month, day: String(Number(match[3])) };
}

/** 2026-11-25 as a person writes it: "25 Nov 2026". */
export function formatNight(iso: string): string {
  const value = parts(iso);
  return value === null ? iso : `${value.day} ${value.month} ${value.year}`;
}

/**
 * A span of nights, written the shortest way that is still unambiguous:
 * "21-23 Nov 2026", "28 Nov - 3 Dec 2026", "28 Dec 2025 - 3 Jan 2026".
 * A list of ISO dates in a sentence is something only a machine reads.
 */
export function formatNightRange(nights: string[]): string {
  const sorted = [...new Set(nights)].sort();
  const first = sorted[0];
  const last = sorted[sorted.length - 1];
  if (first === undefined || last === undefined) return "";
  if (first === last) return formatNight(first);

  const from = parts(first);
  const to = parts(last);
  if (from === null || to === null) return `${formatNight(first)} - ${formatNight(last)}`;

  if (from.year !== to.year) return `${formatNight(first)} - ${formatNight(last)}`;
  if (from.month !== to.month) {
    return `${from.day} ${from.month} - ${to.day} ${to.month} ${to.year}`;
  }
  return `${from.day}-${to.day} ${from.month} ${from.year}`;
}

// --- how the money was worked out --------------------------------------------

/**
 * One sentence per way of working a figure out, and the per-meter detail
 * behind it. Nine meters held at their own usual night is one method applied
 * nine times, not nine findings: printed in full it reads as nine paragraphs
 * that differ by a decimal, and the one thing a reviewer wants - what was
 * done, to how many meters, for how much - has to be reassembled by eye.
 */
export interface MoneyBasis {
  /** Normally one line: a group holds one rule and one method. */
  summary: string[];
  perMeter: { meterId: string; line: string }[];
}

const METHOD: Record<string, string> = {
  reading_held:
    "readings cannot be trusted, so each bill is held or estimated at the unit's usual night",
  under_counting: "each meter counted less than the water it passed, so the bill is short by the difference",
  over_counting: "each meter counted more than the water it passed, so the bill is over by the difference",
  unexplained_spike:
    "use is far above the unit's usual night and nothing in these files explains it",
  catch_up:
    "nights were missed and the meter caught up in one reading; spread over those nights the use is normal",
  service_only: "no change to the resident's bill; the waste is pump and chiller energy",
  no_bill_effect: "no effect on the bill",
  bill_effect_unknown: "the effect on the bill cannot be worked out from these files",
};

function kwhFrom(aedPerNight: number, tariff: Tariff): number {
  if (tariff.perKwh <= 0) return 0;
  return Math.round((aedPerNight / tariff.perKwh) * 10) / 10;
}

export function moneyBasis(group: TriageGroup, parts: MeterMoney[], tariff: Tariff): MoneyBasis {
  const perMeter = parts.map((part) => ({
    meterId: part.meterId,
    // The rule is already in the line above it.
    line: part.basis.replace(new RegExp(`^${group.rule}:\\s*`), ""),
  }));

  // One meter explains itself better than any roll-up of it can.
  if (parts.length < 2) {
    return { summary: group.money.basis, perMeter: [] };
  }

  const bySubCause = new Map<string, MeterMoney[]>();
  for (const part of parts) {
    bySubCause.set(part.subCause, [...(bySubCause.get(part.subCause) ?? []), part]);
  }

  const summary = [...bySubCause.entries()].map(([subCause, members]) => {
    const method = METHOD[subCause] ?? `worked out the same way for each meter`;
    const aedPerNight = members.reduce((sum, part) => sum + part.aedPerNight, 0);
    const kwh = kwhFrom(aedPerNight, tariff);
    const size = count(members.length, "meter");
    // A figure of 0 kWh is not a measurement, it is the absence of one.
    const scale = kwh > 0 ? `${size}, ${kwh.toFixed(1)} kWh a night in total` : size;
    return `${group.rule}: ${method}: ${scale}.`;
  });

  return { summary, perMeter };
}
