import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { addAiText } from "../src/core/partB/aiText.ts";
import { renderSummary } from "../src/core/partB/report.ts";
import { workOrderText } from "../src/core/partB/review.ts";
import { runTriage } from "../src/core/partB/triage.ts";
import type { TriageGroup, TriageReport } from "../src/core/partB/types.ts";
import { createLlmClient, type LlmClient } from "../src/core/shared/llm.ts";
import { createNullLogger } from "../src/core/shared/logger.ts";
import type { LlmProvider, ProviderRequest, ProviderResult } from "../src/core/shared/provider.ts";
import { testConfig } from "./helpers/fakes.ts";
import { twoJobNight } from "./helpers/partB.ts";

/**
 * Step 2: the AI writing pass, with the model mocked.
 *
 * No test here makes a real call. What is being proved is not that the model
 * writes well - we cannot test that - but that nothing it writes reaches the
 * summary unless every identifier and every figure in it came from the facts,
 * and that the run finishes with usable output whatever the model does.
 */

const NIGHT = "2026-11-26";

function report(): TriageReport {
  return runTriage({ dir: twoJobNight(), logger: createNullLogger(), now: new Date("2026-11-26T04:00:00Z") });
}

interface Scripted extends LlmProvider {
  calls: ProviderRequest[];
}

function scripted(handler: (request: ProviderRequest, callNo: number) => ProviderResult | Error): Scripted {
  const calls: ProviderRequest[] = [];
  return {
    name: "scripted",
    calls,
    async generate(request) {
      calls.push(request);
      const outcome = handler(request, calls.length);
      if (outcome instanceof Error) throw outcome;
      return outcome;
    },
  };
}

function json(value: unknown): ProviderResult {
  return { text: JSON.stringify(value), toolCalls: [] };
}

function isSummaryCall(request: ProviderRequest): boolean {
  const properties = (request.responseSchema?.properties ?? {}) as Record<string, unknown>;
  return "summary_paragraph" in properties;
}

function client(provider: Scripted, config = testConfig()): LlmClient {
  return createLlmClient({
    config,
    provider,
    logger: createNullLogger(),
    rateLimiter: { acquire: async () => undefined },
    sleep: async () => undefined,
  });
}

/** Prose that stays inside the facts: no figures, only this job's own ids. */
function goodEntry(groupId: string, confident: boolean) {
  return {
    group_id: groupId,
    cause_text: confident
      ? `The supply temperature sensor on this meter is reading outside the range the meter can measure, so the reading cannot be trusted.`
      : `The running total went backwards. We cannot tell from this data whether the meter was replaced or the wrong register was read.`,
    work_order: {
      title: `Block A: check the meter flagged last night`,
      what_to_check: [
        `Read the meter on site and write down what the display shows.`,
        `Photograph the meter and its label.`,
      ],
      why_it_matters: `The flat cannot be billed until this is settled.`,
    },
  };
}

function goodBatch(reportIn: TriageReport) {
  return {
    groups: reportIn.groups.map((group) => goodEntry(group.id, group.confidence !== "cannot_tell")),
  };
}

describe("the AI writing pass", () => {
  it("accepts text that stays inside the facts", async () => {
    const built = report();
    const provider = scripted((request) =>
      isSummaryCall(request)
        ? json({ summary_paragraph: `Two jobs came out of last night in Block A. Both are drafts for a person to approve.` })
        : json(goodBatch(built)),
    );

    const stats = await addAiText(built, { client: client(provider) });

    expect(stats.groupsAi).toBe(built.groups.length);
    expect(stats.groupsTemplate).toBe(0);
    expect(stats.summarySource).toBe("ai");
    for (const group of built.groups) {
      expect(group.textSource).toBe("ai");
      expect(group.workOrder.textSource).toBe("ai");
      expect(group.causeText).not.toBeNull();
      expect(group.workOrder.title).toContain("Block A");
    }
    // The model never touches a figure, whatever it writes.
    expect(built.totals.byDirection.held.aedTotal).toBeGreaterThan(0);
  });

  it("rejects an invented meter id and keeps the template for that job", async () => {
    const built = report();
    const target = built.groups[0]!;
    const templateTitle = target.workOrder.title;

    const provider = scripted((request) => {
      if (isSummaryCall(request)) return json({ summary_paragraph: `Two jobs in Block A.` });
      const batch = goodBatch(built);
      const entry = batch.groups.find((item) => item.group_id === target.id)!;
      entry.cause_text = `Meter MTR-Z9999 is reading outside the range the meter can measure.`;
      return json(batch);
    });

    const stats = await addAiText(built, { client: client(provider) });

    expect(target.textSource).toBe("template");
    expect(target.workOrder.title).toBe(templateTitle);
    expect(target.textNotes.join(" ")).toContain("MTR-Z9999");
    // Only the bad job falls back; the rest of the night still gets AI text.
    expect(stats.groupsAi).toBe(built.groups.length - 1);
    // One batch call, one correction attempt, one summary call.
    expect(stats.corrections).toBe(1);
  });

  it("rejects an invented number and keeps the template for that job", async () => {
    const built = report();
    const target = built.groups[0]!;

    const provider = scripted((request) => {
      if (isSummaryCall(request)) return json({ summary_paragraph: `Two jobs in Block A.` });
      const batch = goodBatch(built);
      const entry = batch.groups.find((item) => item.group_id === target.id)!;
      entry.work_order.why_it_matters = `This is costing AED 9,999.99 a night.`;
      return json(batch);
    });

    await addAiText(built, { client: client(provider) });

    expect(target.textSource).toBe("template");
    expect(target.textNotes.join(" ")).toContain("9,999.99");
  });

  it("rejects certain wording on a job the code could not call", async () => {
    const built = report();
    const target = built.groups.find((group) => group.confidence === "cannot_tell");
    expect(target, "the fixture needs a cannot_tell job").toBeDefined();

    const provider = scripted((request) => {
      if (isSummaryCall(request)) return json({ summary_paragraph: `Two jobs in Block A.` });
      const batch = goodBatch(built);
      const entry = batch.groups.find((item) => item.group_id === target!.id)!;
      entry.cause_text = `The cause is a meter that was replaced overnight. The site team definitely needs to swap it back.`;
      return json(batch);
    });

    await addAiText(built, { client: client(provider) });

    expect(target!.textSource).toBe("template");
    expect(target!.textNotes.join(" ")).toContain("too certain");
  });

  it("takes the correction when the model fixes its own text", async () => {
    const built = report();
    const target = built.groups[0]!;

    const provider = scripted((request, callNo) => {
      if (isSummaryCall(request)) return json({ summary_paragraph: `Two jobs in Block A.` });
      if (callNo === 1) {
        const batch = goodBatch(built);
        batch.groups.find((item) => item.group_id === target.id)!.cause_text =
          `Meter MTR-Z9999 went wrong.`;
        return json(batch);
      }
      return json({ groups: [goodEntry(target.id, target.confidence !== "cannot_tell")] });
    });

    const stats = await addAiText(built, { client: client(provider) });

    expect(target.textSource).toBe("ai");
    expect(target.textNotes.join(" ")).toContain("correction was accepted");
    expect(stats.groupsAi).toBe(built.groups.length);
  });

  it("completes with templates when the model throws", async () => {
    const built = report();
    const provider = scripted(() => Object.assign(new Error("service unavailable"), { status: 503 }));

    const stats = await addAiText(built, { client: client(provider) });

    expect(stats.groupsAi).toBe(0);
    expect(stats.groupsTemplate).toBe(built.groups.length);
    expect(stats.summarySource).toBe("template");
    expect(stats.notes.join(" ")).toContain("The model call failed");
    for (const group of built.groups) {
      expect(group.textSource).toBe("template");
      expect(group.workOrder.whatToCheck.length).toBeGreaterThan(0);
    }
  });

  it("completes with templates when there is no recording in replay mode", async () => {
    const built = report();
    const provider = scripted(() => new Error("the provider must not be called in replay mode"));
    const replay = createLlmClient({
      config: testConfig({ llmMode: "replay", geminiApiKey: "" }),
      provider,
      logger: createNullLogger(),
      rateLimiter: { acquire: async () => undefined },
      sleep: async () => undefined,
    });

    const stats = await addAiText(built, { client: replay });

    expect(provider.calls).toHaveLength(0);
    expect(stats.groupsAi).toBe(0);
    expect(stats.notes.join(" ")).toContain("RecordingMissingError");
  });

  it("batches the groups instead of one call per job", async () => {
    const built = report();
    const provider = scripted((request) =>
      isSummaryCall(request)
        ? json({ summary_paragraph: `Two jobs in Block A.` })
        : json(goodBatch(built)),
    );

    const stats = await addAiText(built, { client: client(provider), batchSize: 15 });

    expect(built.groups.length).toBeGreaterThan(1);
    // One call for every job in one batch, plus one for the night's paragraph.
    expect(stats.calls).toBe(2);
    expect(provider.calls).toHaveLength(2);
  });

  it("rejects a summary paragraph whose totals are not the night's", async () => {
    const built = report();
    const provider = scripted((request) =>
      isSummaryCall(request)
        ? json({ summary_paragraph: `Last night produced 97 jobs across Block A.` })
        : json(goodBatch(built)),
    );

    const stats = await addAiText(built, { client: client(provider) });

    expect(stats.summarySource).toBe("template");
    expect(stats.summaryParagraph).toBeNull();
    expect(stats.notes.join(" ")).toContain("summary paragraph was rejected");
  });
});

describe("the title in the list", () => {
  /** `Block A: T1 - temperature sensor out of range (1 meter)` and nothing else. */
  const CODE_TITLE = /^[^:]+: [A-Z]\d - .+ \(.+\)$/;

  it("is the code's for an AI group and a template group alike", async () => {
    const built = report();
    const [withAi, withTemplate] = built.groups as [TriageGroup, TriageGroup];
    const before = built.groups.map((group) => group.workOrder.title);

    // The model answers for one group and skips the other, so one of each
    // ends up in the same report. Its title is in its own style.
    const provider = scripted((request) => {
      if (isSummaryCall(request)) return json({ summary_paragraph: `Two jobs in Block A.` });
      const entry = goodEntry(withAi.id, withAi.confidence !== "cannot_tell");
      entry.work_order.title = "Something is up with a meter in Block A overnight";
      return json({ groups: [entry] });
    });

    await addAiText(built, { client: client(provider) });

    expect(withAi.textSource).toBe("ai");
    expect(withTemplate.textSource).toBe("template");
    // Same format, and the same text as before the model was asked anything.
    for (const group of built.groups) expect(group.workOrder.title).toMatch(CODE_TITLE);
    expect(built.groups.map((group) => group.workOrder.title)).toEqual(before);

    // The model's version is kept, and only in the report.
    expect(withAi.ai_title_unused).toBe("Something is up with a meter in Block A overnight");
    expect(withTemplate.ai_title_unused).toBeNull();
    // The prose around it is the model's, which is the point of the AI pass.
    expect(withAi.causeText).not.toBeNull();
  });

  it("does not reach summary.md or the edit box", async () => {
    const built = report();
    const target = built.groups[0]!;
    const invented = "A totally different headline the model preferred";

    const provider = scripted((request) => {
      if (isSummaryCall(request)) return json({ summary_paragraph: `Two jobs in Block A.` });
      const entry = goodEntry(target.id, target.confidence !== "cannot_tell");
      entry.work_order.title = invented;
      return json({ groups: [entry] });
    });

    await addAiText(built, { client: client(provider) });
    const markdown = renderSummary(built);

    expect(target.ai_title_unused).toBe(invented);
    expect(markdown).not.toContain(invented);
    expect(markdown).toContain(target.workOrder.title);
    expect(workOrderText(target).startsWith(target.workOrder.title)).toBe(true);
  });
});

describe("a batch the service was too busy to answer", () => {
  /** 503 "high demand" - the retryable one, and the one the record runs hit. */
  function busy(): Error {
    return Object.assign(new Error("This model is currently experiencing high demand."), {
      status: 503,
    });
  }

  it("retries it once at the end of the run, after the summary", async () => {
    const built = report();
    let batchCalls = 0;

    // Busy for the first batch call, free by the time the run comes back to it.
    const provider = scripted((request) => {
      if (isSummaryCall(request)) return json({ summary_paragraph: `Two jobs in Block A.` });
      batchCalls += 1;
      return batchCalls === 1 ? busy() : json(goodBatch(built));
    });

    const stats = await addAiText(built, {
      // No retries inside the client, so the call counts here are ours.
      client: client(provider, testConfig({ maxRetries: 0 })),
      batchSize: 15,
    });

    expect(stats.groupsAi).toBe(built.groups.length);
    expect(stats.groupsTemplate).toBe(0);
    // The batch, the night's paragraph, then the retry - in that order. The
    // gap is the point: retrying inside the outage is what wasted requests.
    expect(stats.calls).toBe(3);
    expect(provider.calls.map(isSummaryCall)).toEqual([false, true, false]);
  });

  it("keeps the templates when it is still busy at the end", async () => {
    const built = report();
    const provider = scripted((request) =>
      isSummaryCall(request) ? json({ summary_paragraph: `Two jobs in Block A.` }) : busy(),
    );

    const stats = await addAiText(built, {
      client: client(provider, testConfig({ maxRetries: 0 })),
      batchSize: 15,
    });

    expect(stats.groupsAi).toBe(0);
    expect(stats.calls).toBe(3);
    for (const group of built.groups) {
      expect(group.textSource).toBe("template");
      expect(group.workOrder.whatToCheck.length).toBeGreaterThan(0);
    }
    expect(stats.notes.join(" ")).toContain("The model call failed");
  });

  it("does not retry a failure that waiting cannot fix", async () => {
    const built = report();
    const provider = scripted((request) =>
      isSummaryCall(request)
        ? json({ summary_paragraph: `Two jobs in Block A.` })
        : Object.assign(new Error("Quota exceeded for metric: GenerateRequestsPerDayPerProject"), {
            status: 429,
          }),
    );

    const stats = await addAiText(built, {
      client: client(provider, testConfig({ maxRetries: 0 })),
      batchSize: 15,
    });

    expect(stats.groupsAi).toBe(0);
    // One batch call and the summary. A daily quota does not clear by asking
    // again two minutes later, and the request would come out of tomorrow's.
    expect(stats.calls).toBe(2);
  });

  it("retries only the batches that were refused", async () => {
    const built = report();
    let batchCalls = 0;
    const [first] = built.groups as [TriageGroup];

    // One group per batch: the first is refused, the second answers.
    const provider = scripted((request) => {
      if (isSummaryCall(request)) return json({ summary_paragraph: `Two jobs in Block A.` });
      batchCalls += 1;
      const asked = request.turns[0];
      const text = asked !== undefined && "text" in asked ? (asked.text ?? "") : "";
      const isFirst = text.includes(first.id);
      if (isFirst && batchCalls === 1) return busy();
      const group = built.groups.find((candidate) => text.includes(candidate.id))!;
      return json({ groups: [goodEntry(group.id, group.confidence !== "cannot_tell")] });
    });

    const stats = await addAiText(built, {
      client: client(provider, testConfig({ maxRetries: 0 })),
      batchSize: 1,
    });

    // Two batches, the summary, and one retry: the healthy batch is not redone.
    expect(stats.calls).toBe(4);
    expect(stats.groupsAi).toBe(2);
  });
});

describe("the summary a person reads", () => {
  it("uses the AI text where it passed the check and the template where it did not", async () => {
    const built = report();
    const target = built.groups[0]!;
    const paragraph = `Two jobs came out of last night in Block A, both still drafts.`;

    const provider = scripted((request) => {
      if (isSummaryCall(request)) return json({ summary_paragraph: paragraph });
      const batch = goodBatch(built);
      batch.groups.find((item) => item.group_id === target.id)!.cause_text =
        `This is costing AED 9,999.99 a night.`;
      return json(batch);
    });

    await addAiText(built, { client: client(provider) });
    const markdown = renderSummary(built);

    expect(markdown).toContain(paragraph);
    expect(markdown).toContain("written by the model, checked against this job's facts");
    expect(markdown).toContain("AI wording unavailable");
    // A figure the model invented never appears in what a person reads, not
    // even inside the note explaining why its draft was thrown away.
    expect(markdown).not.toContain("9,999.99");
  });
});

describe("--no-ai", () => {
  it("runs the whole triage with no model and no API key", () => {
    const dir = twoJobNight();
    const out = fs.mkdtempSync(path.join(os.tmpdir(), "chs-partb-out-"));

    const stdout = execFileSync(
      process.execPath,
      ["scripts/triage.ts", "--no-ai", "--dir", dir, "--out", out],
      {
        cwd: process.cwd(),
        encoding: "utf8",
        env: { ...process.env, GEMINI_API_KEY: "", LLM_MODE: "live" },
      },
    );

    expect(stdout).toContain("the AI pass was off");
    const written = JSON.parse(
      fs.readFileSync(path.join(out, NIGHT, "triage.json"), "utf8"),
    ) as TriageReport;
    expect(written.text.enabled).toBe(false);
    expect(written.text.calls).toBe(0);
    expect(written.groups.length).toBeGreaterThan(0);
    for (const group of written.groups) expect(group.textSource).toBe("template");
  });
});
