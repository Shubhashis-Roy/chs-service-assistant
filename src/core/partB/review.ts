import fs from "node:fs";
import path from "node:path";

import { round2 } from "./money.ts";
import { OWNER_LABELS, ruleInfo } from "./rules.ts";
import { moneyBasis, textSourceNote, urgencyLine, type MoneyBasis } from "./wording.ts";
import type {
  BillDirection,
  Confidence,
  InfoNote,
  Owner,
  TextStats,
  TriageGroup,
  TriageReport,
  Urgency,
} from "./types.ts";

/**
 * Step 3 of Part B: the human review step, in code.
 *
 * The page over this file can approve, edit or reject a draft work order.
 * Three things are deliberately true here and nowhere else:
 *
 *  - triage.json is never written to. The triage is the machine's account of
 *    the night and must stay exactly as it was produced; a reviewer's opinion
 *    goes in review.json beside it.
 *  - the history is append-only. A decision can be changed, and the change is
 *    a new entry, so "who approved this, and when did it change" always has an
 *    answer. The current status is simply the last entry for that group.
 *  - nothing is sent. There is no send path in this file, and approving marks
 *    a draft as approved and not sent. The brief asks for a human in the loop;
 *    a loop that posts the moment the human clicks is not one.
 */

export type ReviewAction = "approve" | "edit" | "reject";
export type ReviewStatus = "pending" | "approved" | "edited_approved" | "rejected";

export const REVIEW_STATUSES: ReviewStatus[] = [
  "pending",
  "approved",
  "edited_approved",
  "rejected",
];

/** What a reviewer sees next to a badge. "not sent" is part of the status. */
export const STATUS_LABELS: Record<ReviewStatus, string> = {
  pending: "pending",
  approved: "approved - not sent",
  edited_approved: "edited - approved - not sent",
  rejected: "rejected",
};

/** How a decision reads once it has been made, as a sentence starts. */
export const DECISION_LABELS: Record<ReviewStatus, string> = {
  pending: "Pending",
  approved: "Approved",
  edited_approved: "Edited and approved",
  rejected: "Rejected",
};

/**
 * Decisions are stored in UTC, because a stored timestamp has to mean one
 * thing. They are read in an office in Dubai, where 05:10Z is the morning
 * meeting, so that is how they are shown.
 */
export const REVIEW_TIMEZONE = "Asia/Dubai";

export function formatDecisionTime(iso: string): string {
  const when = new Date(iso);
  if (Number.isNaN(when.getTime())) return iso;
  const day = new Intl.DateTimeFormat("en-GB", {
    timeZone: REVIEW_TIMEZONE,
    day: "numeric",
    month: "short",
    year: "numeric",
  }).format(when);
  const time = new Intl.DateTimeFormat("en-GB", {
    timeZone: REVIEW_TIMEZONE,
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(when);
  return `${day}, ${time} Dubai time`;
}

/** "Approved by Aisha, 26 Nov 2026, 09:10 Dubai time". */
export function decisionLine(decision: ReviewDecision): string {
  return `${DECISION_LABELS[decision.status]} by ${decision.reviewer}, ${formatDecisionTime(decision.at)}`;
}

export class ReviewError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ReviewError";
  }
}

export interface ReviewDecision {
  seq: number;
  groupId: string;
  action: ReviewAction;
  /** The status this decision produced, so the file reads without replaying it. */
  status: ReviewStatus;
  reviewer: string;
  at: string;
  /** Required on a rejection: a rejected draft nobody explained cannot be acted on. */
  reason: string | null;
  /** The reviewer's wording, and the draft it replaced. Both are kept. */
  editedText: string | null;
  originalText: string | null;
}

export interface ReviewFile {
  version: 1;
  night: string;
  /** Append-only, oldest first. The last entry for a group is its status. */
  history: ReviewDecision[];
}

export interface DecisionInput {
  groupId: string;
  action: ReviewAction;
  reviewer: string;
  reason?: string;
  text?: string;
  /** Injected by tests so a recorded timestamp is not the wall clock. */
  now?: Date;
}

// --- where the files live ----------------------------------------------------

/** The folder the triage writes to. Resolved the same way the CLI resolves it. */
export function partBDataRoot(cwd: string = process.cwd()): string {
  return path.join(cwd, "data", "partB");
}

export function triageFile(root: string, night: string): string {
  return path.join(root, night, "triage.json");
}

export function reviewFilePath(root: string, night: string): string {
  return path.join(root, night, "review.json");
}

/** Nights with a triage report, newest first. ISO dates sort as text. */
export function listNights(root: string): string[] {
  if (!fs.existsSync(root)) return [];
  return fs
    .readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && fs.existsSync(triageFile(root, entry.name)))
    .map((entry) => entry.name)
    .sort((a, b) => b.localeCompare(a));
}

export function latestNight(root: string): string | null {
  return listNights(root)[0] ?? null;
}

export function readTriage(root: string, night: string): TriageReport {
  const file = triageFile(root, night);
  if (!fs.existsSync(file)) {
    throw new ReviewError(`No triage for ${night}. Run: npm run triage`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (error) {
    throw new ReviewError(
      `${file} is not readable JSON (${error instanceof Error ? error.message : String(error)}).`,
    );
  }
  const report = parsed as TriageReport;
  if (!Array.isArray(report.groups)) {
    throw new ReviewError(`${file} does not look like a triage report.`);
  }
  return report;
}

export function readReview(root: string, night: string): ReviewFile {
  const file = reviewFilePath(root, night);
  if (!fs.existsSync(file)) return { version: 1, night, history: [] };

  const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as ReviewFile;
  // A file we cannot trust would quietly lose someone's decisions.
  if (!Array.isArray(parsed.history)) {
    throw new ReviewError(`${file} does not look like a review file.`);
  }
  return { version: 1, night, history: parsed.history };
}

function writeReview(root: string, night: string, file: ReviewFile): void {
  const dir = path.join(root, night);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(reviewFilePath(root, night), `${JSON.stringify(file, null, 2)}\n`, "utf8");
}

// --- the draft a reviewer edits ---------------------------------------------

/**
 * The work order as plain text, which is what goes in the edit box. Built
 * here rather than in the page so that the text a reviewer edits, the text
 * stored as the original, and the text shown beside their version are the
 * same string by construction.
 */
export function workOrderText(group: TriageGroup): string {
  const order = group.workOrder;
  return [
    order.title,
    "",
    `Where: ${order.where}`,
    "",
    `Why it matters: ${order.whyItMatters}`,
    "",
    "What to check:",
    ...order.whatToCheck.map((check) => `- ${check}`),
  ].join("\n");
}

// --- the view the page renders ----------------------------------------------

/** A meter as the detail panel lists it: enough to find the flat. */
export interface ReviewMeter {
  meterId: string;
  unit: string;
  floor: number;
  gatewayId: string;
  nightsInARow: number;
  firstFlaggedNight: string;
}

/**
 * One decision as the page shows it. The sentence is built here rather than
 * in the page so the list row, the job panel and the history all read the
 * same way, and so the Dubai clock is applied in exactly one place.
 */
export interface ReviewEntry {
  seq: number;
  line: string;
  reason: string | null;
  editedText: string | null;
  originalText: string | null;
}

function entryOf(decision: ReviewDecision): ReviewEntry {
  return {
    seq: decision.seq,
    line: decisionLine(decision),
    reason: decision.reason,
    editedText: decision.editedText,
    originalText: decision.originalText,
  };
}

export interface ReviewGroupView {
  id: string;
  rank: number;
  title: string;
  buildingName: string;
  rule: string;
  rulePlain: string;
  severity: string;
  owner: Owner;
  ownerLabel: string;
  urgency: Urgency;
  direction: BillDirection;
  aedPerNight: number;
  aedTotal: number;
  aedIfBilledUnchecked: number | null;
  confidence: Confidence;
  meterCount: number;
  textSource: "template" | "ai";
  /** Why the wording is not the model's, in one plain line. null when it is. */
  textNote: string | null;
  /** Why this urgency, in a sentence. The score itself is in triage.json. */
  urgencyLine: string;
  /** How the money was worked out: one line per method, detail per meter. */
  moneyBasis: MoneyBasis;
  status: ReviewStatus;
  statusLabel: string;
  /** The last decision for this group, or null while it is pending. */
  decision: ReviewDecision | null;
  /** That decision as one line: who decided what, and when, in Dubai time. */
  decisionLine: string | null;
  /** The decisions it replaced, newest first. Kept, never overwritten. */
  earlier: ReviewEntry[];
  /** The flats behind the meter ids, so the panel does not have to join them. */
  meters: ReviewMeter[];
  /** Everything else the detail panel shows. Facts, not wording. */
  group: TriageGroup;
  draftText: string;
}

export interface ReviewView {
  night: string;
  nights: string[];
  generatedAt: string;
  runId: string;
  tariff: TriageReport["tariff"];
  totals: TriageReport["totals"];
  assumptions: string[];
  inputNotes: string[];
  calloutChecks: string[];
  text: TextStats;
  infoNotes: InfoNote[];
  groups: ReviewGroupView[];
  counts: Record<ReviewStatus, number>;
  /** Decisions for groups this night's triage no longer has. */
  orphanedDecisions: number;
}

/** Everything ever said about one group, oldest first. */
export function decisionsFor(file: ReviewFile, groupId: string): ReviewDecision[] {
  return file.history
    .filter((decision) => decision.groupId === groupId)
    .sort((a, b) => a.seq - b.seq);
}

/** The last word on a group, or null if nobody has said anything yet. */
export function currentDecision(file: ReviewFile, groupId: string): ReviewDecision | null {
  const decisions = decisionsFor(file, groupId);
  return decisions[decisions.length - 1] ?? null;
}

/**
 * Join a night's triage with its decisions.
 *
 * A re-run of the triage rewrites triage.json, so the join is by group id: a
 * group that still exists keeps its decision, and a group that does not is
 * simply not shown. Nothing is deleted from the history - the decision stays
 * in the file as a record that it was once made.
 */
export function buildView(
  report: TriageReport,
  file: ReviewFile,
  nights: string[] = [],
): ReviewView {
  const meterById = new Map(report.meters.map((meter) => [meter.meterId, meter]));
  const moneyByMeter = new Map(report.money.map((part) => [part.meterId, part]));

  const groups: ReviewGroupView[] = report.groups.map((group) => {
    const decisions = decisionsFor(file, group.id);
    const decision = decisions[decisions.length - 1] ?? null;
    const status: ReviewStatus = decision?.status ?? "pending";
    return {
      id: group.id,
      rank: group.rank,
      title: group.workOrder.title,
      buildingName: group.buildingName,
      rule: group.rule,
      rulePlain: ruleInfo(group.rule).plain,
      severity: group.severity,
      owner: group.workOrder.owner,
      ownerLabel: OWNER_LABELS[group.workOrder.owner],
      urgency: group.urgency,
      direction: group.money.direction,
      aedPerNight: round2(group.money.aedPerNight),
      aedTotal: round2(group.money.aedTotal),
      aedIfBilledUnchecked:
        group.money.aedIfBilledUnchecked === null ? null : round2(group.money.aedIfBilledUnchecked),
      confidence: group.confidence,
      meterCount: group.meterCount,
      textSource: group.textSource,
      textNote: textSourceNote(group, report.text),
      urgencyLine: urgencyLine(group, report.tariff.currency),
      moneyBasis: moneyBasis(
        group,
        group.meterIds.flatMap((id) => {
          const part = moneyByMeter.get(id);
          return part === undefined ? [] : [part];
        }),
        report.tariff,
      ),
      meters: group.meterIds.flatMap((meterId) => {
        const meter = meterById.get(meterId);
        // A group whose meter is missing from the report is a broken file, but
        // the id is still worth showing: it is what a person searches for.
        return [
          {
            meterId,
            unit: meter?.unit ?? "",
            floor: meter?.floor ?? 0,
            gatewayId: meter?.gatewayId ?? "",
            nightsInARow: meter?.nightsInARow ?? 0,
            firstFlaggedNight: meter?.firstFlaggedNight ?? "",
          },
        ];
      }),
      status,
      statusLabel: STATUS_LABELS[status],
      decision,
      decisionLine: decision === null ? null : decisionLine(decision),
      earlier: decisions.slice(0, -1).reverse().map(entryOf),
      group,
      draftText: workOrderText(group),
    };
  });

  const counts: Record<ReviewStatus, number> = {
    pending: 0,
    approved: 0,
    edited_approved: 0,
    rejected: 0,
  };
  for (const group of groups) counts[group.status] += 1;

  const known = new Set(report.groups.map((group) => group.id));
  const orphaned = new Set(
    file.history.filter((entry) => !known.has(entry.groupId)).map((entry) => entry.groupId),
  );

  return {
    night: report.night,
    nights,
    generatedAt: report.generatedAt,
    runId: report.runId,
    tariff: report.tariff,
    totals: report.totals,
    assumptions: report.assumptions,
    inputNotes: report.inputNotes,
    calloutChecks: report.calloutChecks,
    text: report.text,
    infoNotes: report.infoNotes,
    groups,
    counts,
    orphanedDecisions: orphaned.size,
  };
}

export interface ReviewFilter {
  owner?: string;
  status?: string;
}

/** The two filters on the list, kept here so the page only has to call it. */
export function matchesFilter(group: ReviewGroupView, filter: ReviewFilter): boolean {
  const owner = filter.owner ?? "";
  const status = filter.status ?? "";
  if (owner !== "" && group.owner !== owner) return false;
  if (status !== "" && group.status !== status) return false;
  return true;
}

export function loadView(root: string, night?: string): ReviewView | null {
  const nights = listNights(root);
  const chosen = night ?? nights[0];
  if (chosen === undefined) return null;
  if (!nights.includes(chosen)) {
    throw new ReviewError(`No triage for ${chosen}. Run: npm run triage`);
  }
  return buildView(readTriage(root, chosen), readReview(root, chosen), nights);
}

// --- making a decision -------------------------------------------------------

const STATUS_FOR: Record<ReviewAction, ReviewStatus> = {
  approve: "approved",
  edit: "edited_approved",
  reject: "rejected",
};

function requireText(value: string | undefined, message: string): string {
  const text = (value ?? "").trim();
  if (text === "") throw new ReviewError(message);
  return text;
}

/**
 * Append one decision and save. Refuses rather than guesses: an unknown group
 * id, a missing reviewer, a rejection with no reason and an empty edit are all
 * errors, because every one of them would leave a record nobody can act on.
 */
export function recordDecision(
  root: string,
  night: string,
  input: DecisionInput,
): { file: ReviewFile; decision: ReviewDecision; view: ReviewView } {
  const report = readTriage(root, night);
  const group = report.groups.find((candidate) => candidate.id === input.groupId);
  if (group === undefined) {
    throw new ReviewError(`There is no job "${input.groupId}" in the triage for ${night}.`);
  }

  // The name is asked for on the job, not once for the page: different people
  // review different jobs, and a decision nobody signed cannot be followed up.
  const reviewer = requireText(
    input.reviewer,
    "Type your name in this job's box before recording a decision.",
  );

  let reason: string | null = null;
  let editedText: string | null = null;
  let originalText: string | null = null;

  if (input.action === "reject") {
    reason = requireText(input.reason, "A rejection needs a reason: say what is wrong with it.");
  } else if (input.action === "edit") {
    editedText = requireText(input.text, "The edited work order cannot be empty.");
    // Captured now, not read back later: the draft can be regenerated by the
    // next triage run, and "what did I change" must still make sense then.
    originalText = workOrderText(group);
    if (editedText === originalText) {
      throw new ReviewError(`The text has not been changed. Use Approve to accept the draft.`);
    }
  }

  const file = readReview(root, night);
  const decision: ReviewDecision = {
    seq: file.history.length + 1,
    groupId: input.groupId,
    action: input.action,
    status: STATUS_FOR[input.action],
    reviewer,
    at: (input.now ?? new Date()).toISOString(),
    reason,
    editedText,
    originalText,
  };

  // Append. Earlier entries are never touched, so a changed decision keeps the
  // one it replaced, with both names and both timestamps.
  const saved: ReviewFile = { version: 1, night, history: [...file.history, decision] };
  writeReview(root, night, saved);

  return { file: saved, decision, view: buildView(report, saved, listNights(root)) };
}
