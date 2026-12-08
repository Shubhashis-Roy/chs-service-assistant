import { audioMimeType, imageMimeType, type LlmClient } from "../shared/llm.ts";
import type { LlmFile } from "../shared/provider.ts";
import type { CaseAttachment } from "./caseState.ts";
import {
  TRANSCRIBE_PROMPT,
  TRANSCRIBE_SCHEMA,
  VISION_PROMPT,
  VISION_SCHEMA,
  type TranscribeOutput,
  type VisionOutput,
} from "./prompts/index.ts";

/**
 * Turns whatever arrived on WhatsApp into plain text for the conversation
 * model.
 *
 * The chat model never sees the raw bytes. Three reasons: audio and images
 * cost far more tokens on every subsequent turn of the conversation, the
 * transcription and the photo reading are separately checkable steps a
 * reviewer can audit, and a stable text turn keeps the record/replay key
 * stable across runs.
 */

export type InboundMessage =
  | { type: "text"; text: string }
  /**
   * `caption` is the words typed beside the file. WhatsApp sends a photo and
   * its caption as one message, and the caption is usually where the useful
   * sentence is ("compressor stopped, alarm on the screen"), so it must not
   * be dropped just because a file came with it.
   */
  | { type: "voice"; fileName: string; bytes: Uint8Array; caption?: string }
  | { type: "image"; fileName: string; bytes: Uint8Array; caption?: string };

/**
 * A message we will not put in front of the chat model. Each value is also a
 * key in fallbacks.ts, so the engine always has a fixed reply to send.
 */
export type IntakeProblem =
  | "unclear_voice"
  | "unreadable_image"
  | "photo_not_equipment"
  | "unsupported_file"
  | "empty_text";

/**
 * Limits applied before any API call, because the cost of a huge input is
 * paid whether or not the answer is useful. WhatsApp itself caps voice notes
 * and photos well below these, so hitting one means something is wrong.
 */
export const MAX_TEXT_CHARS = 2_000;
export const MAX_VOICE_BYTES = 5 * 1024 * 1024;
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

export interface IntakeResult {
  /** What the conversation model is shown. Null when we must not call it. */
  modelText: string | null;
  /**
   * What goes into the ticket's `original_messages`: the customer's own words
   * and nothing else, with a voice note marked as one so a technician can see
   * it was spoken rather than typed.
   *
   * It never carries what *we* made of a file. A description of a photo is
   * ours, not theirs, and a line like "the image shows a controller showing
   * alarm A12" sitting among the customer's messages reads as something they
   * said. It goes to `attachments[].description_en`, where its author is
   * clear.
   */
  originalText: string;
  /**
   * Only what the customer themselves wrote or said: typed words, a voice
   * note's transcript, a photo's caption. Empty for a photo sent on its own,
   * because a photo has no words.
   *
   * The same words as `originalText` without the voice marker. It is also the
   * script we read the customer's language from, which is why a voice note
   * keeps its transcript here even though the chat page shows the recording
   * rather than the words.
   */
  customerText: string;
  /** Language signal from this message, if any. */
  language: string | null;
  attachment: CaseAttachment | null;
  /** Set when the message cannot be used and a fixed reply is owed instead. */
  problem: IntakeProblem | null;
  /** Original character count when the text was shortened for the model. */
  truncatedFrom: number | null;
}

function listOrNone(items: string[]): string {
  return items.length > 0 ? items.join(", ") : "none";
}

/** A file we will not upload. The customer is told the same thing either way. */
function tooLarge(
  message: Extract<InboundMessage, { type: "voice" | "image" }>,
  limit: number,
): IntakeResult {
  return {
    modelText: null,
    // The customer said nothing we can quote; the attachment below records
    // the file and why it was refused.
    originalText: "",
    customerText: "",
    language: null,
    attachment: {
      type: message.type,
      file: message.fileName,
      description_en: "File was too large to process.",
      transcript_original: null,
      transcript_en: null,
      problem: `file too large (${message.bytes.byteLength} bytes, limit ${limit})`,
    },
    problem: "unsupported_file",
    truncatedFrom: null,
  };
}

async function readVoice(
  message: Extract<InboundMessage, { type: "voice" }>,
  llm: LlmClient,
): Promise<IntakeResult> {
  if (message.bytes.byteLength > MAX_VOICE_BYTES) return tooLarge(message, MAX_VOICE_BYTES);

  let mimeType: string;
  try {
    mimeType = audioMimeType(message.fileName);
  } catch {
    return {
      modelText: null,
      originalText: "",
      customerText: "",
      language: null,
      attachment: {
        type: "voice",
        file: message.fileName,
        description_en: "Voice note in a file type we cannot open.",
        transcript_original: null,
        transcript_en: null,
        problem: "unsupported file type",
      },
      problem: "unsupported_file",
      truncatedFrom: null,
    };
  }

  const file: LlmFile = { bytes: message.bytes, mimeType, name: message.fileName };
  const heard = await llm.generateStructured<TranscribeOutput>({
    step: "transcribe",
    prompt: TRANSCRIBE_PROMPT,
    files: [file],
    schema: TRANSCRIBE_SCHEMA,
  });

  // A guess at an unclear recording is worse than admitting we did not hear
  // it: the whole ticket would be built on invented symptoms.
  if (!heard.is_clear || !heard.transcript_original) {
    return {
      modelText: null,
      originalText: "",
      customerText: "",
      language: null,
      attachment: {
        type: "voice",
        file: message.fileName,
        description_en: "Voice note could not be understood.",
        transcript_original: null,
        transcript_en: null,
        problem: heard.unclear_reason ?? "unclear audio",
      },
      problem: "unclear_voice",
      truncatedFrom: null,
    };
  }

  const english = heard.transcript_en ?? "";
  return {
    modelText: `[voice note, language ${heard.language}] ${heard.transcript_original}\n(English: ${english})`,
    // Marked, because on a ticket a bare sentence reads as something typed,
    // and a transcript is a machine's reading of audio - worth knowing when
    // a word looks wrong. The English goes to the attachment, not here.
    originalText: `[voice note] ${heard.transcript_original}`,
    // A voice note is the customer speaking, so the transcript is their words.
    customerText: heard.transcript_original,
    language: heard.language,
    attachment: {
      type: "voice",
      file: message.fileName,
      description_en: english || heard.transcript_original,
      transcript_original: heard.transcript_original,
      transcript_en: heard.transcript_en,
      problem: null,
    },
    problem: null,
    truncatedFrom: null,
  };
}

async function readImage(
  message: Extract<InboundMessage, { type: "image" }>,
  llm: LlmClient,
): Promise<IntakeResult> {
  if (message.bytes.byteLength > MAX_IMAGE_BYTES) return tooLarge(message, MAX_IMAGE_BYTES);

  let mimeType: string;
  try {
    mimeType = imageMimeType(message.fileName);
  } catch {
    return {
      modelText: null,
      originalText: "",
      customerText: "",
      language: null,
      attachment: {
        type: "image",
        file: message.fileName,
        description_en: "Photo in a file type we cannot open.",
        transcript_original: null,
        transcript_en: null,
        problem: "unsupported file type",
      },
      problem: "unsupported_file",
      truncatedFrom: null,
    };
  }

  const file: LlmFile = { bytes: message.bytes, mimeType, name: message.fileName };
  const seen = await llm.analyzeImage<VisionOutput>(file, VISION_SCHEMA, VISION_PROMPT);

  if (!seen.readable) {
    return {
      modelText: null,
      originalText: "",
      customerText: "",
      language: null,
      attachment: {
        type: "image",
        file: message.fileName,
        description_en: seen.description_en || "Photo could not be read.",
        transcript_original: null,
        transcript_en: null,
        problem: seen.unreadable_reason ?? "unreadable",
      },
      problem: "unreadable_image",
      truncatedFrom: null,
    };
  }

  if (seen.image_kind === "other") {
    // We can see it clearly and it is still not evidence about a machine.
    // Keeping it on the case is right; feeding it to the chat model as if it
    // were a nameplate is how a wrong serial gets onto a ticket.
    return {
      modelText: null,
      originalText: "",
      customerText: "",
      language: null,
      attachment: {
        type: "image",
        file: message.fileName,
        description_en: seen.description_en,
        transcript_original: null,
        transcript_en: null,
        problem: "photo does not show the equipment",
      },
      problem: "photo_not_equipment",
      truncatedFrom: null,
    };
  }

  // A serial read off a photo is a candidate, not a fact: a single misread
  // character would silently attach the ticket to someone else's machine.
  const summary = [
    `kind=${seen.image_kind}`,
    `serial=${seen.serial_number ?? "not readable"}`,
    `brand=${seen.brand ?? "not readable"}`,
    `model=${seen.model ?? "not readable"}`,
    `equipment=${seen.equipment_type ?? "not readable"}`,
    `error_codes=${listOrNone(seen.error_codes)}`,
    `status=${seen.status_text ?? "none"}`,
    `readings=${listOrNone(seen.readings)}`,
  ].join(", ");

  return {
    modelText:
      `[photo read by system: ${summary}]\n${seen.description_en}\n` +
      `Any serial above is only what the photo appears to show. Check it with find_machine before relying on it.`,
    originalText: "",
    customerText: "",
    language: null,
    attachment: {
      type: "image",
      file: message.fileName,
      description_en: seen.description_en,
      // Kept apart from the description so code can later ask "did this
      // serial come off a photo on this case?" without parsing prose.
      serialRead: seen.serial_number,
      transcript_original: null,
      transcript_en: null,
      problem: null,
    },
    problem: null,
    truncatedFrom: null,
  };
}

export function intakeText(message: Extract<InboundMessage, { type: "text" }>): IntakeResult {
  const text = message.text.trim();

  if (!text) {
    return {
      modelText: null,
      originalText: "",
      customerText: "",
      language: null,
      attachment: null,
      problem: "empty_text",
      truncatedFrom: null,
    };
  }

  // The ticket keeps every word the customer wrote; only the model's copy is
  // shortened, so nothing is lost from the record a technician reads.
  const tooLong = text.length > MAX_TEXT_CHARS;
  return {
    modelText: tooLong ? `${text.slice(0, MAX_TEXT_CHARS)}\n[message truncated]` : text,
    originalText: text,
    customerText: text,
    language: null,
    attachment: null,
    problem: null,
    truncatedFrom: tooLong ? text.length : null,
  };
}

/**
 * Folds the customer's own words back into what the file turned into.
 *
 * The caption decides two things the file cannot. It carries the language
 * signal, because a photo has no language. And it means the message is
 * answerable even when the file was not usable: a customer who writes a
 * sentence and attaches a blurry photo has still told us something, so they
 * get a real reply instead of only "I could not read your photo". The
 * attachment keeps its own `problem` either way, so the ticket stays honest.
 */
function withCaption(result: IntakeResult, raw: string | undefined): IntakeResult {
  const caption = (raw ?? "").trim();
  if (!caption) return result;

  const tooLong = caption.length > MAX_TEXT_CHARS;
  const forModel = tooLong ? `${caption.slice(0, MAX_TEXT_CHARS)}\n[message truncated]` : caption;

  const aboutTheFile =
    result.modelText ??
    `[the attached file could not be used: ${result.attachment?.problem ?? "unknown"}. ` +
      `Say so in your reply, then answer the message above.]`;

  return {
    ...result,
    modelText: `${forModel}\n${aboutTheFile}`,
    originalText: result.originalText ? `${caption}\n${result.originalText}` : caption,
    customerText: result.customerText ? `${caption}\n${result.customerText}` : caption,
    problem: null,
    truncatedFrom: tooLong ? caption.length : result.truncatedFrom,
  };
}

export async function intake(message: InboundMessage, llm: LlmClient): Promise<IntakeResult> {
  switch (message.type) {
    case "text":
      return intakeText(message);
    case "voice":
      return withCaption(await readVoice(message, llm), message.caption);
    case "image":
      return withCaption(await readImage(message, llm), message.caption);
  }
}
