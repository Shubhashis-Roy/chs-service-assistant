import { describe, expect, it } from "vitest";

import { addAiText } from "../src/core/partB/aiText.ts";
import { renderSummary } from "../src/core/partB/report.ts";
import { buildView, readReview, type ReviewGroupView } from "../src/core/partB/review.ts";
import { runTriage } from "../src/core/partB/triage.ts";
import type { TriageReport } from "../src/core/partB/types.ts";
import { urgencyLine } from "../src/core/partB/wording.ts";
import { createLlmClient } from "../src/core/shared/llm.ts";
import { createNullLogger } from "../src/core/shared/logger.ts";
import type { LlmProvider } from "../src/core/shared/provider.ts";
import { apiError, testConfig } from "./helpers/fakes.ts";
import { twoJobNight } from "./helpers/partB.ts";

/**
 * What a reviewer is allowed to be shown.
 *
 * A work order in front of a site engineer at seven in the morning must not
 * contain a provider's JSON, an exception name or an HTTP status: none of it
 * is actionable, and all of it makes a working fallback look like a crash.
 * The same detail is genuinely useful to whoever debugs the run, so it is kept
 * - in triage.json and the run log, and nowhere a reviewer looks.
 */

/** The body Gemini actually returned during the record run that prompted this. */
const PROVIDER_ERROR =
  '{"error":{"code":503,"message":"This model is currently experiencing high demand. ' +
  'Spikes in demand are usually temporary. Please try again later.","status":"UNAVAILABLE"}}';

function failingProvider(): LlmProvider {
  return {
    name: "always-busy",
    generate: () => Promise.reject(apiError(503, PROVIDER_ERROR)),
  };
}

/** A night where the AI pass ran and every call fell over. */
async function reportWithFailedAi(): Promise<TriageReport> {
  const report = runTriage({
    dir: twoJobNight(),
    logger: createNullLogger(),
    now: new Date("2026-11-26T04:00:00Z"),
  });
  await addAiText(report, {
    client: createLlmClient({
      config: testConfig({ maxRetries: 0 }),
      provider: failingProvider(),
      logger: createNullLogger(),
      rateLimiter: { acquire: async () => undefined },
      sleep: async () => undefined,
    }),
    model: "test-model",
  });
  return report;
}

/**
 * The shapes that mean "this leaked from a machine": JSON, an exception name,
 * an HTTP status code. Plain lowercase "error" is left alone deliberately -
 * "a software or decoding error in the reading pipeline" is R3's cause in the
 * rule table, and banning the word would mean lying about the rule.
 */
const LEAKS: { pattern: RegExp; what: string }[] = [
  { pattern: /[{}]/, what: "JSON braces" },
  { pattern: /Error\b/, what: "an exception name" },
  { pattern: /"code"|\bcode\s*[:=]?\s*\d/i, what: "an error code" },
  { pattern: /\b\d{3}\s*(UNAVAILABLE|RESOURCE_EXHAUSTED)\b|UNAVAILABLE|RESOURCE_EXHAUSTED/, what: "a provider status" },
  { pattern: /\bstack\b|\bat .*\.ts:\d+/, what: "a stack trace" },
];

function leaksIn(text: string): string[] {
  return LEAKS.filter(({ pattern }) => pattern.test(text)).map(({ what }) => what);
}

/** Every string the review page puts in front of a person. */
function reviewerText(group: ReviewGroupView): string[] {
  return [
    group.title,
    group.statusLabel,
    group.urgencyLine,
    group.textNote ?? "",
    group.rulePlain,
    group.ownerLabel,
    group.group.cause,
    group.group.causeText ?? "",
    group.group.confidenceReason,
    ...group.group.links,
    ...group.group.notes,
    group.group.workOrder.title,
    group.group.workOrder.where,
    group.group.workOrder.whyItMatters,
    ...group.group.workOrder.whatToCheck,
    ...group.group.money.basis,
    group.draftText,
  ];
}

describe("nothing a machine said reaches the reviewer", () => {
  it("keeps the provider's error out of the review page", async () => {
    const report = await reportWithFailedAi();
    const view = buildView(report, { version: 1, night: report.night, history: [] });

    for (const group of view.groups) {
      for (const text of reviewerText(group)) {
        expect(leaksIn(text), `"${text}"`).toEqual([]);
      }
      // The fallback is explained, in one line, in words.
      expect(group.textSource).toBe("template");
      expect(group.textNote).toBe(
        "AI wording unavailable (AI service busy or check failed); standard wording used.",
      );
    }
  });

  it("keeps it out of summary.md", async () => {
    const report = await reportWithFailedAi();
    const markdown = renderSummary(report);

    // Line by line, so a failure names the line that leaked.
    for (const line of markdown.split("\n")) {
      // The provenance line names the folder the files came from; a path is
      // not a machine talking, and the folder is the reviewer's own.
      if (line.startsWith("Generated ")) continue;
      expect(leaksIn(line), line).toEqual([]);
    }
    expect(markdown).toContain("AI wording unavailable");
    expect(markdown).not.toContain(PROVIDER_ERROR);
  });

  it("still keeps the real reason where it is useful", async () => {
    const report = await reportWithFailedAi();

    // triage.json carries it: text.notes for the run, textNotes per job.
    expect(report.text.notes.join(" ")).toContain("503");
    expect(report.groups[0]?.textNotes.join(" ")).toContain("LLMUnavailableError");
  });

  it("says nothing special when there was no AI pass to fail", () => {
    const report = runTriage({
      dir: twoJobNight(),
      logger: createNullLogger(),
      now: new Date("2026-11-26T04:00:00Z"),
    });
    const view = buildView(report, readReview("/nonexistent", report.night));

    // --no-ai: the standard wording is simply the wording, not a fallback.
    expect(view.groups.every((group) => group.textNote === null)).toBe(true);
    expect(renderSummary(report)).not.toContain("AI wording unavailable");
  });
});

describe("why this urgency", () => {
  function line(overrides: Partial<TriageReport["groups"][number]>): string {
    const base = runTriage({
      dir: twoJobNight(),
      logger: createNullLogger(),
      now: new Date("2026-11-26T04:00:00Z"),
    }).groups[0]!;
    return urgencyLine({ ...base, ...overrides }, "AED");
  }

  it("reads as a sentence about the night, not a score", () => {
    const text = line({
      urgency: "this_week",
      meterCount: 1,
      nightsRunning: 7,
      money: {
        direction: "too_high",
        subCause: "over_counting",
        aedPerNight: 157.65,
        aedTotal: 1103.55,
        aedIfBilledUnchecked: null,
        basis: [],
      },
    });

    expect(text).toBe("This week: about AED 157.65 a night too high on 1 meter, running for 7 nights.");
    expect(text).not.toMatch(/score|severity|reach \d/i);
  });

  it("explains a job that costs nothing by what it reaches", () => {
    const text = line({
      urgency: "today",
      meterCount: 20,
      floors: [1, 2, 3, 4, 5],
      nightsRunning: 3,
      money: {
        direction: "none",
        subCause: "no_bill_effect",
        aedPerNight: 0,
        aedTotal: 0,
        aedIfBilledUnchecked: null,
        basis: [],
      },
    });

    expect(text).toBe(
      "Today: no effect on the bill, but 20 meters across 5 floors are affected, running for 3 nights.",
    );
  });

  it("leaves out the run when a flag is new tonight", () => {
    const text = line({
      urgency: "scheduled",
      meterCount: 1,
      nightsRunning: 1,
      money: {
        direction: "held",
        subCause: "reading_held",
        aedPerNight: 20.05,
        aedTotal: 20.05,
        aedIfBilledUnchecked: null,
        basis: [],
      },
    });

    expect(text).toBe("Scheduled: about AED 20.05 a night held off the bill on 1 meter.");
  });
});
