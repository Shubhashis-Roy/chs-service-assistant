import { EMERGENCY_LINE } from "../shared/config.ts";
import { applyFacts, addNote, type CaseState, type Urgency } from "./caseState.ts";
import { fallbackMessage } from "./fallbacks.ts";
import { digitsOnly, normaliseDigits } from "./guardrails.ts";

/**
 * Safety does not depend on the model noticing. If the customer says "burning
 * smell" and the model classifies it as P3, the keyword check overrides it:
 * a missed P1 is the worst outcome this system can produce, and a wrongly
 * escalated ticket only costs a dispatcher a phone call.
 */

/** Single words or phrases that are a safety risk on their own. */
const DIRECT_RISK = [
  // English
  "smoke",
  "smoking",
  "burning smell",
  "burnt smell",
  "smell of burning",
  "burning",
  "sparks",
  "sparking",
  "fire",
  "flames",
  "gas smell",
  "smell of gas",
  "gas leak",
  "refrigerant leak",
  "refrigerant smell",
  "ammonia smell",
  "electric shock",
  "shock from",
  // Romanised Hindi / Urdu
  "dhuan",
  "dhuaan",
  "dhooan",
  "jalne ki bu",
  "jalne ki boo",
  "jal raha",
  "aag lag",
  "chingari",
  "gas ki bu",
  "gas leak ho",
  "karant",
  // Arabic
  "دخان",
  "رائحة احتراق",
  "رائحة حريق",
  "حريق",
  "شرر",
  "تسرب غاز",
  "رائحة غاز",
  "تسرب فريون",
  "صعقة كهربائية",
  // Hindi
  "धुआं",
  "धुआँ",
  "जलने की",
  "आग लग",
  "चिंगारी",
  "गैस की",
  "गैस रिसाव",
  "करंट",
  // Urdu
  "دھواں",
  "جلنے کی بو",
  "آگ لگ",
  "چنگاری",
  "گیس کی بو",
  "گیس لیک",
  "کرنٹ",
];

/**
 * Water is only a safety risk next to electrics, so these are checked as a
 * pair. On its own, "water leaking" is an ordinary drain-pan complaint.
 */
const WATER_WORDS = ["water", "leaking water", "paani", "ماء", "مياه", "تسرب ماء", "पानी", "پانی"];
const ELECTRICAL_WORDS = [
  "electric",
  "electrical",
  "wiring",
  "panel",
  "socket",
  "breaker",
  "bijli",
  "كهرباء",
  "كهربائي",
  "لوحة كهرباء",
  "बिजली",
  "बिजली के",
  "بجلی",
];

function containsAny(haystack: string, needles: string[]): string | null {
  for (const needle of needles) {
    if (haystack.includes(needle.toLowerCase())) return needle;
  }
  return null;
}

/** Returns the phrase that fired, so the dispatcher note can say why. */
export function detectSafetyKeyword(text: string): string | null {
  const haystack = text.toLowerCase();

  const direct = containsAny(haystack, DIRECT_RISK);
  if (direct) return direct;

  const water = containsAny(haystack, WATER_WORDS);
  const electrical = containsAny(haystack, ELECTRICAL_WORDS);
  if (water && electrical) return `${water} + ${electrical}`;

  return null;
}

export function mentionsSafetyRisk(texts: string[]): string | null {
  for (const text of texts) {
    const hit = detectSafetyKeyword(text);
    if (hit) return hit;
  }
  return null;
}

/**
 * What this case's safety picture is, as one comparable string.
 *
 * Only a change here means a NEW safety symptom, and only that earns the
 * emergency number a second time. The scan runs over everything said so far,
 * so a risk mentioned on turn one keeps producing the same signature on turn
 * two - which is exactly when we must not alarm the customer again.
 */
export function safetySignature(texts: string[], flaggedByModel: boolean): string {
  const found = new Set<string>();
  for (const text of texts) {
    const hit = detectSafetyKeyword(text);
    if (hit) found.add(hit);
  }
  const words = [...found].sort().join(",");
  return `${words || "none"}${flaggedByModel ? "|reported" : ""}`;
}

/**
 * Rule 7: either signal is enough. Urgency is forced to P1 even if the model
 * suggested something milder, and the reason records which signal fired.
 */
export function applySafetyRules(state: CaseState, texts: string[]): CaseState {
  const keyword = mentionsSafetyRisk(texts);
  const flaggedByModel = state.facts.safetyConcern;

  if (!keyword && !flaggedByModel) return state;

  let next = applyFacts(state, {
    safetyConcern: true,
    urgencySuggested: "P1",
    urgencyReason:
      state.facts.urgencyReason ??
      (keyword
        ? `Possible safety risk: customer mentioned "${keyword}".`
        : "Possible safety risk reported during the conversation."),
  });

  // The model's own reason can be milder than P1; say plainly why we escalated.
  next = applyFacts(next, { urgencySuggested: "P1" });

  if (keyword) {
    // A fact about the customer's message, not about our machinery: the
    // dispatcher reads this note, and how we found it is in the run log.
    next = addNote(next, `Safety wording in the customer's message ("${keyword}") - raised to P1.`);
  }
  return next;
}

/**
 * Who gets the emergency number.
 *
 * ASSUMPTION (also in the README): a safety case always gets it, and any P1
 * gets it while the desk is closed. A P1 that is not a safety risk is still
 * "stock or life at risk" by our own urgency definition, and with the desk
 * shut there is otherwise nobody for that customer to reach until morning.
 * P2-P4 never get it: a line that everyone is given is a line nobody answers.
 */
export function needsEmergencyLine(options: {
  safetyConcern: boolean;
  urgency: Urgency | null;
  deskClosed: boolean;
}): boolean {
  if (options.safetyConcern) return true;
  return options.urgency === "P1" && options.deskClosed;
}

/** Digit-insensitive: the model may write the number in Arabic-Indic digits. */
export function containsEmergencyLine(text: string, line: string = EMERGENCY_LINE): boolean {
  return digitsOnly(text).includes(digitsOnly(line));
}

/**
 * The policy says a P1 customer must be told what to do and given the
 * emergency line. If the model's reply left it out, we append our own fixed
 * text rather than ask the model again: this message is too important to be
 * generated.
 */
export function ensureSafetyMessage(
  reply: string,
  language: string,
  line: string = EMERGENCY_LINE,
): string {
  if (containsEmergencyLine(reply, line)) return reply;
  return `${reply.trim()}\n\n${fallbackMessage("safety_message", language, { line })}`;
}

/**
 * A P1 that is not a safety case. It gets the number but NOT the isolator
 * instruction: telling someone whose cold room is failing to switch it off
 * would destroy exactly the stock the P1 is about.
 */
export function ensureEmergencyLine(
  reply: string,
  language: string,
  line: string = EMERGENCY_LINE,
): string {
  if (containsEmergencyLine(reply, line)) return reply;
  return `${reply.trim()}\n\n${fallbackMessage("emergency_line_note", language, { line })}`;
}

export const __testing = { DIRECT_RISK, WATER_WORDS, ELECTRICAL_WORDS, normaliseDigits };
