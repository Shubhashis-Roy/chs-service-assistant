import { round2 } from "./money.ts";
import type { BillDirection, TextStats, TriageGroup, Urgency } from "./types.ts";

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
