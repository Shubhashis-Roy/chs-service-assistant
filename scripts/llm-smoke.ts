import "dotenv/config";
import fs from "node:fs";
import path from "node:path";
import { getConfig } from "../src/core/shared/config.ts";
import {
  audioMimeType,
  getLlmClient,
  imageMimeType,
  type JsonSchema,
  type LlmFile,
} from "../src/core/shared/llm.ts";

/**
 * Proves the multimodal path end to end against real files: one voice note and
 * one photo, two API calls. Mainly here to confirm that Gemini accepts
 * WhatsApp's Ogg/Opus audio without us transcoding it first.
 */

const NAMEPLATE_SCHEMA: JsonSchema = {
  type: "object",
  properties: {
    readable: { type: "boolean" },
    serial_number: { type: ["string", "null"] },
    model: { type: ["string", "null"] },
    error_code: { type: ["string", "null"] },
    visible_text: { type: "string" },
  },
  required: ["readable", "serial_number", "model", "error_code", "visible_text"],
  additionalProperties: false,
};

const IMAGE_PROMPT =
  "This is a photo sent by a customer: an equipment nameplate or a controller " +
  "screen. Report only what is actually printed on it. Use null for anything " +
  "that is not shown.";

function firstFileIn(dir: string): string {
  const entries = fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && !entry.name.startsWith("."))
    .map((entry) => entry.name)
    .sort();

  const first = entries[0];
  if (!first) throw new Error(`No files found in ${dir}`);
  return path.join(dir, first);
}

function loadFile(file: string, mimeType: string): LlmFile {
  return { bytes: fs.readFileSync(file), mimeType, name: path.basename(file) };
}

async function main(): Promise<void> {
  const config = getConfig();
  const client = getLlmClient();
  const partA = path.join(config.paths.sampleData, "partA");

  const audioPath = firstFileIn(path.join(partA, "audio"));
  const imagePath = firstFileIn(path.join(partA, "images"));

  console.log(`mode=${config.llmMode}  log=${client.logger.file}`);
  console.log(`transcribe model=${config.models.transcribe}  vision model=${config.models.vision}`);

  console.log(`\n--- audio: ${path.basename(audioPath)} (${audioMimeType(audioPath)}) ---`);
  const transcript = await client.transcribeAudio(loadFile(audioPath, audioMimeType(audioPath)));
  console.log(`audible : ${transcript.audible}`);
  console.log(`language: ${transcript.language}`);
  console.log(`note    : ${transcript.note}`);
  console.log(`text    : ${transcript.transcript}`);

  console.log(`\n--- image: ${path.basename(imagePath)} (${imageMimeType(imagePath)}) ---`);
  const seen = await client.analyzeImage(
    loadFile(imagePath, imageMimeType(imagePath)),
    NAMEPLATE_SCHEMA,
    IMAGE_PROMPT,
  );
  console.log(JSON.stringify(seen, null, 2));

  console.log(`\nDone. 2 API calls (plus any retry). Run log: ${client.logger.file}`);
}

main().catch((error: unknown) => {
  if (error instanceof Error) {
    console.error(`\n${error.name}: ${error.message}`);
    if (error.name === "LlmError" || error.message.toLowerCase().includes("mime")) {
      console.error("If the audio MIME type was rejected, stop and report it before transcoding.");
    }
  } else {
    console.error(error);
  }
  process.exitCode = 1;
});
