import type { LlmClient } from "../shared/llm.ts";
import type { ChatTurn } from "../shared/provider.ts";
import { groupFacts, nightFacts } from "./facts.ts";
import {
  PROMPT_VERSION,
  SUMMARY_SCHEMA,
  TRIAGE_BATCH_SCHEMA,
  TRIAGE_SYSTEM,
  summaryPrompt,
  triagePrompt,
} from "./prompts/index.ts";
import { checkText } from "./textCheck.ts";
import type { TextStats, TriageGroup, TriageReport } from "./types.ts";

/**
 * Step 2, part 3 and 5: the AI pass, and what happens when it goes wrong.
 *
 * The model writes prose for jobs the code has already decided. Groups go up
 * in batches so one night costs a handful of calls rather than one per job,
 * and the rate limiter inside the client keeps those calls under the free
 * tier's limit.
 *
 * Every answer is checked against the facts it was written from. A failed
 * check gets one correction attempt with the problems listed; after that the
 * group keeps the Step 1 template and the run carries on. The same is true of
 * a model that is down, out of quota, or has no recording in replay mode: the
 * triage is a deterministic report with or without it, so nothing here is ever
 * allowed to stop the morning summary being produced.
 */

/** Enough context per call to be worth the round trip, small enough to stay reliable. */
export const BATCH_SIZE = 15;

interface AiWorkOrder {
  title: string;
  what_to_check: string[];
  why_it_matters: string;
}

interface AiGroupText {
  group_id: string;
  cause_text: string;
  work_order: AiWorkOrder;
}

interface AiBatch {
  groups: AiGroupText[];
}

export interface AiTextOptions {
  client: LlmClient;
  batchSize?: number;
  /** Named in the report so a reader knows which model wrote the prose. */
  model?: string;
}

function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

function textsOf(entry: AiGroupText): string[] {
  return [entry.cause_text, entry.work_order.title, entry.work_order.why_it_matters, ...entry.work_order.what_to_check];
}

/** The same outage repeated over every batch is one fact, not ten. */
function addNote(stats: TextStats, note: string): void {
  if (!stats.notes.includes(note)) stats.notes.push(note);
}

function describe(error: unknown): string {
  if (error instanceof Error) return `${error.name}: ${error.message.split("\n")[0] ?? ""}`;
  return String(error);
}

function applyText(group: TriageGroup, entry: AiGroupText): void {
  group.causeText = entry.cause_text.trim();
  group.textSource = "ai";
  group.workOrder.title = entry.work_order.title.trim();
  group.workOrder.whatToCheck = entry.work_order.what_to_check.map((line) => line.trim()).filter((line) => line !== "");
  group.workOrder.whyItMatters = entry.work_order.why_it_matters.trim();
  group.workOrder.textSource = "ai";
}

function checkGroup(group: TriageGroup, report: TriageReport, entry: AiGroupText) {
  const members = report.meters.filter((item) => group.meterIds.includes(item.meterId));
  return checkText(textsOf(entry), {
    packet: groupFacts(group, report),
    confidence: group.confidence,
    counts: {
      meters: group.meterCount,
      floors: group.floors.length,
      units: new Set(members.map((item) => item.unit).filter((unit) => unit !== "")).size,
    },
    otherBuildingNames: [...new Set(report.groups.map((other) => other.buildingName))].filter(
      (name) => name !== group.buildingName,
    ),
  });
}

function correctionTurn(problems: { group: TriageGroup; problems: string[] }[]): string {
  const lines = problems.map(
    ({ group, problems: list }) => `${group.id}:\n${list.map((line) => `  - ${line}`).join("\n")}`,
  );
  return [
    `These entries were rejected by the fact check. Fix only these and return them again,`,
    `in the same schema, with the same group_id values and nothing else:`,
    ``,
    ...lines,
  ].join("\n");
}

/**
 * Writes AI prose into `report` in place and returns what happened. Never
 * throws: every failure path ends with the Step 1 template still in place.
 */
export async function addAiText(report: TriageReport, options: AiTextOptions): Promise<TextStats> {
  const { client } = options;
  const logger = client.logger;
  const batchSize = options.batchSize ?? BATCH_SIZE;

  const stats: TextStats = {
    enabled: true,
    promptVersion: PROMPT_VERSION,
    model: options.model ?? null,
    groupsAi: 0,
    groupsTemplate: report.groups.length,
    summarySource: "template",
    summaryParagraph: null,
    calls: 0,
    corrections: 0,
    notes: [],
  };

  for (const batch of chunk(report.groups, batchSize)) {
    const packets = batch.map((group) => groupFacts(group, report));
    const turns: ChatTurn[] = [{ role: "user", text: triagePrompt(packets) }];

    let answer: AiBatch;
    try {
      stats.calls += 1;
      answer = await client.generateStructured<AiBatch>({
        step: "triage",
        promptVersion: PROMPT_VERSION,
        system: TRIAGE_SYSTEM,
        turns,
        schema: TRIAGE_BATCH_SCHEMA,
      });
    } catch (error) {
      addNote(stats, `The model call failed (${describe(error)}); those jobs kept the template.`);
      logger.log("ai_text_failed", {
        groups: batch.map((group) => group.id),
        error: describe(error),
      });
      for (const group of batch) group.textNotes.push(`Template text: the model call failed (${describe(error)}).`);
      continue;
    }

    const byId = new Map(answer.groups.map((entry) => [entry.group_id, entry]));
    const rejected: { group: TriageGroup; problems: string[] }[] = [];

    for (const group of batch) {
      const entry = byId.get(group.id);
      if (entry === undefined) {
        group.textNotes.push(`Template text: the model returned nothing for this job.`);
        logger.log("ai_text_missing", { group: group.id });
        continue;
      }
      const result = checkGroup(group, report, entry);
      if (result.ok) {
        applyText(group, entry);
        logger.log("ai_text_accepted", { group: group.id });
      } else {
        rejected.push({ group, problems: result.problems });
        logger.log("ai_text_rejected", { group: group.id, problems: result.problems });
      }
    }

    if (rejected.length === 0) continue;

    // One correction attempt, with the exact problems. If the model cannot fix
    // its own text when told what is wrong with it, we stop asking.
    let retry: AiBatch;
    try {
      stats.calls += 1;
      stats.corrections += 1;
      retry = await client.generateStructured<AiBatch>({
        step: "triage",
        promptVersion: PROMPT_VERSION,
        system: TRIAGE_SYSTEM,
        turns: [
          ...turns,
          { role: "model", text: JSON.stringify(answer) },
          { role: "user", text: correctionTurn(rejected) },
        ],
        schema: TRIAGE_BATCH_SCHEMA,
      });
    } catch (error) {
      logger.log("ai_text_failed", {
        stage: "correction",
        groups: rejected.map(({ group }) => group.id),
        error: describe(error),
      });
      for (const { group, problems } of rejected) {
        group.textNotes.push(`Template text: ${problems.join(" ")} The correction attempt failed.`);
      }
      addNote(stats, `A correction attempt failed (${describe(error)}).`);
      continue;
    }

    const retryById = new Map(retry.groups.map((entry) => [entry.group_id, entry]));
    for (const { group, problems } of rejected) {
      const entry = retryById.get(group.id);
      const result = entry === undefined ? null : checkGroup(group, report, entry);
      if (entry !== undefined && result !== null && result.ok) {
        applyText(group, entry);
        group.textNotes.push(`The model's first draft was rejected and its correction was accepted.`);
        logger.log("ai_text_accepted", { group: group.id, afterCorrection: true });
      } else {
        group.textNotes.push(`Template text: ${problems.join(" ")}`);
        // The problems themselves stay on the group and in the run log. They
        // quote what the model made up, and an invented figure repeated in the
        // summary header would read exactly like a real one.
        addNote(stats, `${group.id} kept the template: its text did not match that job's facts.`);
        logger.log("ai_text_fallback", { group: group.id, problems });
      }
    }
  }

  stats.groupsAi = report.groups.filter((group) => group.textSource === "ai").length;
  stats.groupsTemplate = report.groups.length - stats.groupsAi;

  // The paragraph is one more call over the night's totals, checked the same way.
  const facts = nightFacts(report);
  try {
    stats.calls += 1;
    const result = await client.generateStructured<{ summary_paragraph: string }>({
      step: "triage",
      promptVersion: PROMPT_VERSION,
      system: TRIAGE_SYSTEM,
      turns: [{ role: "user", text: summaryPrompt(facts) }],
      schema: SUMMARY_SCHEMA,
    });
    const check = checkText([result.summary_paragraph], { packet: facts, confidence: "high" });
    if (check.ok) {
      stats.summaryParagraph = result.summary_paragraph.trim();
      stats.summarySource = "ai";
      logger.log("ai_summary_accepted", {});
    } else {
      addNote(stats, `The summary paragraph was rejected: it did not match the night's totals.`);
      logger.log("ai_summary_rejected", { problems: check.problems });
    }
  } catch (error) {
    addNote(stats, `No AI summary paragraph: ${describe(error)}`);
    logger.log("ai_summary_failed", { error: describe(error) });
  }

  report.text = stats;
  logger.log("ai_text_done", {
    groupsAi: stats.groupsAi,
    groupsTemplate: stats.groupsTemplate,
    summarySource: stats.summarySource,
    calls: stats.calls,
    corrections: stats.corrections,
    promptVersion: stats.promptVersion,
  });
  return stats;
}
