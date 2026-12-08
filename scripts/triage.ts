import "dotenv/config";
import path from "node:path";

import { getConfig } from "../src/core/shared/config.ts";
import { createLlmClient } from "../src/core/shared/llm.ts";
import { createRunLogger, type RunLogger } from "../src/core/shared/logger.ts";
import { addAiText } from "../src/core/partB/aiText.ts";
import { PROMPT_VERSION } from "../src/core/partB/prompts/index.ts";
import { runTriage } from "../src/core/partB/triage.ts";
import { renderGroupRow, textSourceLine, writeReport } from "../src/core/partB/report.ts";

/**
 * Part B: the morning triage.
 *
 *   npm run triage
 *   npm run triage -- --dir sample_data/partB --out data/partB
 *
 * The triage itself makes no model calls: the grouping, the arithmetic, the
 * cause table and the fallback work-order text are all code. Step 2 adds a
 * writing pass on top, which can be turned off with --no-ai. The config is
 * only loaded when the AI pass is wanted, and a config that will not load is
 * not fatal: the run says so and uses the templates, because a reviewer with
 * an empty .env should still get the whole report.
 */

interface Args {
  dir: string;
  out: string;
  logsDir: string;
  ai: boolean;
  help: boolean;
}

function parseArgs(argv: string[], cwd: string): Args {
  const args: Args = {
    dir: path.join(cwd, "sample_data", "partB"),
    out: path.join(cwd, "data", "partB"),
    logsDir: path.join(cwd, "logs"),
    ai: true,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    const value = argv[i + 1];
    if (flag === "--help" || flag === "-h") {
      args.help = true;
    } else if (flag === "--no-ai") {
      args.ai = false;
    } else if (flag === "--dir" && value !== undefined) {
      args.dir = path.resolve(cwd, value);
      i += 1;
    } else if (flag === "--out" && value !== undefined) {
      args.out = path.resolve(cwd, value);
      i += 1;
    } else if (flag !== undefined && flag.startsWith("-")) {
      throw new Error(`Unknown option "${flag}". Try --help.`);
    }
  }

  return args;
}

const USAGE = `Part B: morning triage over one night of billing flags.

  npm run triage                               triage sample_data/partB
  npm run triage -- --dir <folder>             triage another night's files
  npm run triage -- --out <folder>             write the report somewhere else
  npm run triage -- --no-ai                    templates only, no model calls

Reads reading_flag.csv, readings_last14.csv, meters.csv, buildings.csv,
building_callouts.csv and the tariff file from <folder>. The night is taken
from the flags file. Writes <out>/<night>/triage.json and summary.md, and
logs the run to logs/<runId>.jsonl. Nothing is sent: every work order is a
draft until a person approves it.
`;

/**
 * Build the client only when the AI pass is on. Anything that stops it being
 * built - no key, a bad LLM_MODE - is reported and the run continues with the
 * templates, which is the same path a model outage takes.
 */
async function writeAiText(report: ReturnType<typeof runTriage>, logger: RunLogger): Promise<string | null> {
  try {
    const config = getConfig();
    const client = createLlmClient({ config, logger, promptVersion: PROMPT_VERSION });
    await addAiText(report, { client, model: config.models.triage });
    return null;
  } catch (error) {
    const reason = error instanceof Error ? error.message.split("\n")[0] ?? "" : String(error);
    logger.log("ai_text_skipped", { reason });
    report.text.notes.push(`The AI pass could not start: ${reason}`);
    return reason;
  }
}

async function main(): Promise<void> {
  const cwd = process.cwd();
  const args = parseArgs(process.argv.slice(2), cwd);

  if (args.help) {
    process.stdout.write(USAGE);
    return;
  }

  const logger = createRunLogger(args.logsDir);
  const report = runTriage({ dir: args.dir, logger });

  const skipped = args.ai ? await writeAiText(report, logger) : null;
  const written = writeReport(args.out, report);
  logger.log("triage_written", { jsonFile: written.jsonFile, summaryFile: written.summaryFile });

  const currency = report.tariff.currency;
  const out: string[] = [];
  const held = report.totals.byDirection.held;
  const low = report.totals.byDirection.too_low;
  const high = report.totals.byDirection.too_high;
  const aed = (value: number): string => `${currency} ${value.toFixed(2)}`;

  out.push(
    `Night ${report.night}: ${report.totals.flagRows} flag rows -> ${report.totals.meters} meters ` +
      `-> ${report.totals.groups} jobs, ${report.totals.infoNotes} no-action flag(s).`,
  );
  out.push("");
  // Never one combined figure: these three are different decisions.
  out.push(`Bill held (cannot bill yet):   ${aed(held.aedPerNight)}/night, ${aed(held.aedTotal)} so far, ${held.groups} job(s)`);
  out.push(`Bill too low (revenue lost):   ${aed(low.aedPerNight)}/night, ${aed(low.aedTotal)} so far, ${low.groups} job(s)`);
  out.push(`Bill too high (possible credit): ${aed(high.aedPerNight)}/night, ${aed(high.aedTotal)} so far, ${high.groups} job(s)`);
  out.push(`No bill effect:                ${report.totals.noBillEffectGroups} job(s)`);
  if (report.totals.aedIfBilledUnchecked !== null) {
    out.push(
      `If billed unchecked (R1/R2/R3): ${aed(report.totals.aedIfBilledUnchecked)} ` +
        `(negative = the bill would come out as a credit)`,
    );
  }
  out.push("");
  out.push(
    `rank | group | building | rule | meters | bill | ${currency}/night | ${currency} total | ` +
      `if billed unchecked | owner | confidence | urgency`,
  );
  for (const group of report.groups) out.push(renderGroupRow(group, currency));
  if (report.infoNotes.length > 0) {
    out.push("");
    out.push(`No action needed:`);
    for (const note of report.infoNotes) {
      out.push(
        `  ${note.buildingName} ${note.rule} ${note.meterCount} meter(s) ` +
          `(${note.meterIds.join(", ")}): ${note.headline}`,
      );
    }
  }
  out.push("");
  out.push(`Text: ${textSourceLine(report)}`);
  if (skipped !== null) out.push(`       Figures and templates are unaffected.`);
  out.push("");
  out.push(`Summary:  ${written.summaryFile}`);
  out.push(`Full data: ${written.jsonFile}`);
  out.push(`Run log:  ${logger.file}`);
  out.push(`All ${report.totals.groups} work orders are drafts. Nothing has been sent.`);

  process.stdout.write(`${out.join("\n")}\n`);
  logger.log("triage_done", {
    groups: report.totals.groups,
    groupsAi: report.text.groupsAi,
    groupsTemplate: report.text.groupsTemplate,
  });
}

await main();
