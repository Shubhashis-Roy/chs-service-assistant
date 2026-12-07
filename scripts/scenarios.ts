import "dotenv/config";
import fs from "node:fs";
import path from "node:path";
import { createInterface, type Interface } from "node:readline/promises";
import { getConfig } from "../src/core/shared/config.ts";
import { handleInbound, resetCase, type Outbound } from "../src/core/partA/engine.ts";
import type { InboundMessage } from "../src/core/partA/intake.ts";
import { createQueue } from "../src/core/partA/queue.ts";
import { caseIdFromPhone } from "../src/core/partA/caseState.ts";

/**
 * Runs whole conversations end to end, the way the reviewers will.
 *
 * It takes any file with the shape of scenarios_visible.json, so an unseen
 * scenario file works without touching the code. Follow-up answers come from
 * a separate answers file (or the keyboard with --interactive), because the
 * assistant is supposed to ask questions and a one-shot runner would never
 * exercise that.
 */

interface ScenarioMessage {
  type: "text" | "voice" | "image";
  content?: string;
  file?: string;
}

interface Scenario {
  id: string;
  title: string;
  from_phone: string;
  messages: ScenarioMessage[];
}

interface ScenarioFile {
  scenarios: Scenario[];
}

type AnswersFile = Record<string, string[]>;

const DEFAULT_SCENARIOS = path.join("sample_data", "partA", "scenarios_visible.json");
const DEFAULT_ANSWERS = path.join("scenarios", "answers.json");
const MAX_FOLLOW_UPS = 6;

interface Options {
  scenariosFile: string;
  answersFile: string;
  only: string[];
  interactive: boolean;
}

function parseArgs(argv: string[]): Options {
  const options: Options = {
    scenariosFile: DEFAULT_SCENARIOS,
    answersFile: DEFAULT_ANSWERS,
    only: [],
    interactive: false,
  };

  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--only") {
      const value = argv[index + 1];
      if (!value) throw new Error("--only needs a scenario id, e.g. --only S3");
      options.only.push(...value.split(",").map((id) => id.trim()).filter(Boolean));
      index += 1;
    } else if (argument === "--answers") {
      const value = argv[index + 1];
      if (!value) throw new Error("--answers needs a file path");
      options.answersFile = value;
      index += 1;
    } else if (argument === "--interactive") {
      options.interactive = true;
    } else if (argument && !argument.startsWith("--")) {
      options.scenariosFile = argument;
    }
  }

  return options;
}

function loadAnswers(file: string): AnswersFile {
  if (!fs.existsSync(file)) return {};
  const raw = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
  const answers: AnswersFile = {};
  for (const [id, value] of Object.entries(raw)) {
    if (id.startsWith("_")) continue; // comment keys
    if (Array.isArray(value)) {
      answers[id] = value.filter((item): item is string => typeof item === "string");
    }
  }
  return answers;
}

function toInbound(message: ScenarioMessage, scenarioDir: string): InboundMessage {
  if (message.type === "text") {
    return { type: "text", text: message.content ?? "" };
  }
  if (!message.file) throw new Error(`A ${message.type} message needs a "file"`);

  const full = path.join(scenarioDir, message.file);
  const bytes = fs.readFileSync(full);
  const fileName = path.basename(full);
  return message.type === "voice"
    ? { type: "voice", fileName, bytes }
    : { type: "image", fileName, bytes };
}

function printReplies(replies: Outbound[]): void {
  for (const reply of replies) {
    const tag = reply.fallback ? ` [fixed message: ${reply.fallback}]` : "";
    console.log(`  assistant (${reply.language})${tag}: ${reply.text.replace(/\n/g, "\n    ")}`);
  }
}

/**
 * One scenario must not take the run down with it. The engine already turns
 * an AI failure into a fixed reply, so reaching here means something worse -
 * and the next scenario can still tell us something.
 */
function reportFailure(caseId: string, error: unknown): void {
  const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  console.log(`  AI error: ${message}`);
  console.log(`  run log: ${path.join(getConfig().paths.logs, `${caseId}.jsonl`)}`);
}

async function runScenario(
  scenario: Scenario,
  scenarioDir: string,
  answers: string[],
  interactive: boolean,
  rl: Interface | null,
): Promise<void> {
  const caseId = `scenario-${scenario.id}-${caseIdFromPhone(scenario.from_phone)}`;
  resetCase(caseId);

  console.log(`\n=== ${scenario.id}: ${scenario.title} ===`);
  console.log(`from ${scenario.from_phone}`);

  let logFile = "";
  let ticketId: string | null = null;

  for (const message of scenario.messages) {
    const inbound = toInbound(message, scenarioDir);
    console.log(
      `  customer: ${inbound.type === "text" ? inbound.text : `<${inbound.type} ${inbound.fileName}>`}`,
    );
    try {
      const result = await handleInbound(caseId, scenario.from_phone, inbound);
      printReplies(result.replies);
      ticketId = result.envelope?.ticket_id ?? ticketId;
    } catch (error) {
      reportFailure(caseId, error);
      return;
    }
    logFile = `${caseId}.jsonl`;
  }

  // Keep answering while the assistant still needs something, the way a real
  // customer would, so the follow-up questions actually get exercised.
  const queue = createQueue();
  const pending = [...answers];

  for (let turn = 0; turn < MAX_FOLLOW_UPS; turn += 1) {
    const envelope = queue.findByCaseId(caseId);
    if (envelope && envelope.ticket.status !== "needs_info") break;

    let answer = pending.shift();
    if (answer === undefined && interactive && rl) {
      answer = (await rl.question("  you (as the customer, blank to stop): ")).trim();
      if (!answer) break;
    }
    if (answer === undefined) break;

    console.log(`  customer: ${answer}`);
    try {
      const result = await handleInbound(caseId, scenario.from_phone, {
        type: "text",
        text: answer,
      });
      printReplies(result.replies);
      ticketId = result.envelope?.ticket_id ?? ticketId;
    } catch (error) {
      reportFailure(caseId, error);
      return;
    }
  }

  const envelope = queue.findByCaseId(caseId);
  if (envelope) {
    console.log(`\n  --- ticket ${envelope.ticket_id} (${envelope.dispatcher_state}) ---`);
    console.log(JSON.stringify(envelope.ticket, null, 2));
  } else {
    console.log(`\n  --- no ticket was created (ticketId seen: ${ticketId ?? "none"}) ---`);
  }
  console.log(`  run log: ${path.join(getConfig().paths.logs, logFile)}`);
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
  const config = getConfig();

  // The current Dubai time is inside the system prompt, so it is inside the
  // recording key. Without a frozen clock a recorded run can never replay.
  if ((config.llmMode === "record" || config.llmMode === "replay") && !config.nowOverride) {
    throw new Error(
      `LLM_MODE=${config.llmMode} needs a fixed clock. Set CHS_NOW, for example:\n` +
        `  CHS_NOW=2026-12-07T09:30:00+04:00 LLM_MODE=${config.llmMode} npm run scenarios`,
    );
  }

  const file = path.resolve(options.scenariosFile);
  const scenarioFile = JSON.parse(fs.readFileSync(file, "utf8")) as ScenarioFile;
  const scenarioDir = path.dirname(file);
  const answers = loadAnswers(path.resolve(options.answersFile));

  const wanted = options.only.length
    ? scenarioFile.scenarios.filter((scenario) => options.only.includes(scenario.id))
    : scenarioFile.scenarios;

  if (wanted.length === 0) throw new Error(`No scenarios matched ${options.only.join(", ")}`);

  console.log(
    `mode=${config.llmMode}  clock=${config.nowOverride || "real time"}  scenarios=${wanted.length}`,
  );

  const rl = options.interactive
    ? createInterface({ input: process.stdin, output: process.stdout })
    : null;

  try {
    for (const scenario of wanted) {
      try {
        await runScenario(scenario, scenarioDir, answers[scenario.id] ?? [], options.interactive, rl);
      } catch (error) {
        // Reading a scenario's file, or writing its ticket, can fail too.
        const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
        console.log(`\n  ${scenario.id} could not be run: ${message}`);
      }
    }
  } finally {
    rl?.close();
  }

  console.log(`\nQueue: ${createQueue().file}`);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? `${error.name}: ${error.message}` : error);
  process.exitCode = 1;
});
