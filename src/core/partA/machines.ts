import type { CaseState } from "./caseState.ts";
import type { Machine, Repo } from "./repo.ts";

/**
 * Which machine the customer is talking about, decided by code.
 *
 * The model may read a serial off a photo, or repeat one the customer typed,
 * and it may narrow a list down to one plausible unit. What it may not do is
 * decide that the customer confirmed a machine: "the AC isn't cooling" from a
 * customer with two split ACs is not a choice, and a ticket that says the
 * serial was confirmed sends a technician to one of two rooms on a coin flip.
 */

/**
 * The kinds of equipment a customer can describe in words, and the words the
 * register uses for the same thing. Deliberately a small keyword table rather
 * than anything clever: it only has to answer "which of their machines could
 * they mean", and a wrong guess costs the dispatcher one extra question on a
 * call they are making anyway.
 */
export const EQUIPMENT_KINDS: { kind: string; words: string[] }[] = [
  { kind: "cold room", words: ["cold room", "coldroom", "cold-room", "cold store", "chiller room", "freezer room", "walk-in"] },
  { kind: "freezer", words: ["freezer", "deep freeze"] },
  { kind: "chiller", words: ["chiller"] },
  { kind: "air conditioning unit", words: ["air conditioner", "air-conditioner", "air conditioning", "ac unit", "split ac", "split unit", "packaged ac", "vrf", "fcu", "ahu", "air handling"] },
  { kind: "air compressor", words: ["compressor", "compressed air", "air dryer"] },
  { kind: "ice machine", words: ["ice machine", "ice maker"] },
];

export function kindOf(text: string): { kind: string; words: string[] } | null {
  const haystack = text.toLowerCase();
  for (const entry of EQUIPMENT_KINDS) {
    if (entry.words.some((word) => haystack.includes(word))) return entry;
  }
  return null;
}

/** A bare "ac" on its own, which is too short to keyword-match safely above. */
const SHORT_AC = /(^|[^a-z])a\.?\s?c\.?([^a-z]|$)/i;

/** What the customer has told us about the machine, in one string. */
function describedBy(state: CaseState): string {
  return [state.facts.machineDescription, state.facts.machineType, ...state.facts.symptoms]
    .filter(Boolean)
    .join(" ");
}

function machineIsKind(machine: Machine, kind: { words: string[] }): boolean {
  const type = machine.type.toLowerCase().replace(/-/g, " ");
  return kind.words.some((word) => type.includes(word.replace(/-/g, " ")));
}

/**
 * Serials are written by humans: "spl-sb-1288", "SPL SB 1288" and
 * "SPLSB1288" are the same machine, and a check that says otherwise would
 * throw away the customer's own evidence.
 */
export function compactSerial(value: string): string {
  return value.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

/**
 * Did the customer themselves give us this serial? Their typed messages and
 * their voice transcripts count. Nothing we wrote about them does.
 */
export function serialStatedByCustomer(state: CaseState, serial: string): boolean {
  const target = compactSerial(serial);
  if (target.length < 4) return false;

  const spoken = [
    ...state.originalMessages,
    ...state.attachments.map((attachment) => attachment.transcript_original ?? ""),
    ...state.attachments.map((attachment) => attachment.transcript_en ?? ""),
  ];
  return spoken.some((text) => compactSerial(text).includes(target));
}

/** Was this serial read off a photo on THIS case? */
export function serialReadFromPhoto(state: CaseState, serial: string): boolean {
  const target = compactSerial(serial);
  if (target.length < 4) return false;

  return state.attachments.some(
    (attachment) =>
      attachment.type === "image" &&
      attachment.serialRead != null &&
      compactSerial(attachment.serialRead) === target,
  );
}

/**
 * The machines on record that could be the one the customer means.
 *
 * Verified senders only: for anyone else we hold no register entry we are
 * allowed to reason from, and offering a list would confirm whose machines
 * they are. With nothing described, every machine of theirs is a candidate -
 * which is how a customer with exactly one machine still gets it offered back
 * for confirmation rather than silently assumed.
 */
export function candidateMachines(state: CaseState, repo: Repo): Machine[] {
  if (!state.verified || !state.customerId) return [];

  const theirs = repo.listMachinesForCustomer(state.customerId);
  const onSite = state.facts.siteId
    ? theirs.filter((machine) => machine.site_id === state.facts.siteId)
    : theirs;

  const described = describedBy(state);
  const kind = kindOf(described) ?? (SHORT_AC.test(described) ? kindOf("split ac") : null);
  if (!kind) return onSite;

  const fitting = onSite.filter((machine) => machineIsKind(machine, kind));
  // Nothing of theirs is that kind of equipment: the register may simply be
  // out of date, so we keep the whole list rather than claim they have none.
  return fitting.length > 0 ? fitting : onSite;
}

/** How many we will read back before a WhatsApp message turns into a form. */
const MAX_CHOICES = 4;

/** "or", in each language we hold messages for. */
const JOINER: Record<string, string> = {
  en: "or",
  ar: "\u0623\u0648",
  hi: "\u092F\u093E",
  ur: "\u06CC\u0627",
};

/**
 * Plain descriptions a customer can answer. Never a serial, and never
 * anything else from the record - a customer should not have to read their
 * own asset list back to us.
 *
 * In English we name the type and where it is. In any other language we give
 * the location only, and the question around it supplies the word for
 * "unit": "the Cold-room condensing unit at Chamber 1" dropped whole into a
 * Hindi sentence is our filing system talking, not us talking to them. The
 * location is a label they read on their own site, and translating either
 * one in code would be inventing words for the register.
 */
export function describeChoices(machines: Machine[], language = "en"): string {
  const options = machines
    .slice(0, MAX_CHOICES)
    .map((machine) =>
      language === "en"
        ? `the ${machine.type} at ${machine.location_in_site}`
        : machine.location_in_site,
    );

  if (options.length <= 1) return options[0] ?? "";
  const last = options[options.length - 1] as string;
  return `${options.slice(0, -1).join(", ")}, ${JOINER[language] ?? JOINER.en} ${last}`;
}
