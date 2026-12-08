import type { JsonSchema } from "../../shared/provider.ts";

/**
 * Step 2, part 2: what we ask the model for, and what we will accept back.
 *
 * The division of labour is the point. The code has already decided the cause,
 * the owner, the confidence, the urgency and every figure; none of that is in
 * the schema below, so the model cannot change them even if it wanted to. What
 * it is asked for is the part it is genuinely better at: saying the same thing
 * in English a site engineer can act on at seven in the morning.
 */

export const TRIAGE_SYSTEM = `You write the morning work orders for a district cooling company in Dubai.

Readers are the site team, the developer who runs the reading pipeline, the plant operator and
the billing team. Write plain, direct English. Short sentences. No marketing words, no jargon,
no exclamation marks. British spelling.

You are given FACTS about each job. The facts were worked out by a program from last night's
meter files. They are the only thing you know.

Rules you must follow:
1. Use only the facts given for that job. Never mention a meter, unit, floor, building, gateway
   or rule code that is not in that job's facts.
2. Never invent, change, round or add up a number. If a figure is not in the facts, do not
   write a figure.
3. Do not change the cause. Say the same cause the facts give, in your own plain words.
4. Do not raise the confidence. If confidence is cannot_tell, your text must say plainly that
   we cannot tell from this data which cause it is, and must not promise one.
5. Do not write the owner, the urgency, the confidence, the money fields or a list of meter
   ids as output fields. The program fills those in around your text.
6. what_to_check is what a person does on site or at a desk, in order, one action per line.
   Keep each line under about 20 words.
7. Nothing you write is sent to anybody. A person reads and approves every work order first.`;

export const TRIAGE_BATCH_SCHEMA: JsonSchema = {
  type: "object",
  properties: {
    groups: {
      type: "array",
      items: {
        type: "object",
        properties: {
          group_id: { type: "string" },
          cause_text: { type: "string" },
          work_order: {
            type: "object",
            properties: {
              title: { type: "string" },
              what_to_check: { type: "array", items: { type: "string" } },
              why_it_matters: { type: "string" },
            },
            required: ["title", "what_to_check", "why_it_matters"],
            additionalProperties: false,
          },
        },
        required: ["group_id", "cause_text", "work_order"],
        additionalProperties: false,
      },
    },
  },
  required: ["groups"],
  additionalProperties: false,
};

export const SUMMARY_SCHEMA: JsonSchema = {
  type: "object",
  properties: { summary_paragraph: { type: "string" } },
  required: ["summary_paragraph"],
  additionalProperties: false,
};

export function triagePrompt(packets: unknown[]): string {
  return [
    `Write the text for ${packets.length} job(s).`,
    ``,
    `For each job give:`,
    `- cause_text: one or two sentences saying what has gone wrong, in plain words.`,
    `- work_order.title: a short line a person can scan, naming the building and the problem.`,
    `- work_order.what_to_check: the steps for whoever picks this up.`,
    `- work_order.why_it_matters: one or two sentences on what it costs or risks, using only`,
    `  the figures in the facts.`,
    ``,
    `Return one entry per job, with the same group_id. FACTS:`,
    JSON.stringify(packets, null, 2),
  ].join("\n");
}

export function summaryPrompt(facts: unknown): string {
  return [
    `Write one short paragraph (3 to 5 sentences) for the top of this morning's triage summary.`,
    ``,
    `Say what last night's flags add up to and what the day should start with. Use only the`,
    `figures below. Keep the three money directions apart: money we cannot bill yet, money we`,
    `are not billing, and money residents may be owed back are three different things and must`,
    `never be added together. Do not list meter ids.`,
    ``,
    `FACTS:`,
    JSON.stringify(facts, null, 2),
  ].join("\n");
}
