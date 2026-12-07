/**
 * Which language we answer in. The policy is explicit that we reply in the
 * language the customer actually used, which may differ from the one on their
 * record, so the record is only ever the last resort.
 *
 * The script check is a sanity check on the model, not a replacement for it:
 * the model can tell Hindi from Urdu by vocabulary, but it also sometimes
 * reports the language it *translated into*. A script we can see in the bytes
 * is harder to argue with, so where the two disagree the script wins.
 */

/** Languages we hold hand-written fallback messages for. */
export const SUPPORTED_LANGUAGES = ["en", "ar", "hi", "ur"] as const;
export type SupportedLanguage = (typeof SUPPORTED_LANGUAGES)[number];

export const DEFAULT_LANGUAGE: SupportedLanguage = "en";

const DEVANAGARI = /[ऀ-ॿ]/;
const ARABIC_SCRIPT = /[؀-ۿݐ-ݿﭐ-﷿ﹰ-﻿]/;
/** Letters that exist in Urdu but not in Arabic: ٹ ڈ ڑ ں ھ ے ہ گ چ پ ژ */
const URDU_ONLY = /[ٹڈڑںھےہۃگچپژ]/;

/** Trims "en-GB", "EN", " eng " and the model's "unknown"/"und" to a bare code. */
export function normaliseLanguageCode(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const code = raw.trim().toLowerCase().split(/[-_]/)[0] ?? "";
  if (!code || code === "unknown" || code === "und" || code === "zxx") return null;
  if (code.length === 3) {
    const threeToTwo: Record<string, string> = {
      eng: "en",
      ara: "ar",
      hin: "hi",
      urd: "ur",
    };
    return threeToTwo[code] ?? code;
  }
  return code.length === 2 ? code : null;
}

/**
 * What the characters themselves say. Returns null when the text carries no
 * script signal (plain Latin letters could be English, romanised Hindi or a
 * serial number, so we do not guess).
 */
export function detectScriptLanguage(text: string): "ar" | "hi" | "ur" | null {
  if (DEVANAGARI.test(text)) return "hi";
  if (ARABIC_SCRIPT.test(text)) return URDU_ONLY.test(text) ? "ur" : "ar";
  return null;
}

export interface LanguageSignals {
  /** The customer's text, or a voice note's transcript in its own language. */
  text?: string | null;
  /** What the transcriber or the model reported. */
  reported?: string | null;
  /** The language we answered in on the previous turn. */
  previous?: string | null;
  /** language_preference from the customer record. */
  recordPreference?: string | null;
}

/**
 * Fallback chain, in order: what the script shows, what the model reported,
 * the previous turn, the record, then English.
 *
 * ASSUMPTION: for a voice note we cannot understand at all (no transcript, no
 * script, no previous turn) we answer in the record's language. A known
 * customer is more likely to read their own language than English, and the
 * message we send is a fixed, human-written "please resend" either way.
 */
export function resolveReplyLanguage(signals: LanguageSignals): string {
  const fromScript = signals.text ? detectScriptLanguage(signals.text) : null;
  return (
    fromScript ??
    normaliseLanguageCode(signals.reported) ??
    normaliseLanguageCode(signals.previous) ??
    normaliseLanguageCode(signals.recordPreference) ??
    DEFAULT_LANGUAGE
  );
}

export function isSupportedLanguage(code: string): code is SupportedLanguage {
  return (SUPPORTED_LANGUAGES as readonly string[]).includes(code);
}
