import fs from "node:fs";
import path from "node:path";
import { getConfig, type Config } from "../shared/config.ts";

/**
 * Everything we have sent a customer, in one append-only file. It exists so
 * that "did we ever promise this customer a time?" has a single, checkable
 * answer, and so the chat page can show the same history the dispatcher sees.
 *
 * `source` is the important column: only "dispatcher" messages may contain a
 * confirmed visit time.
 *
 * Nothing is ever removed from the file. "New conversation" therefore moves a
 * per-case cursor instead: the record of what a customer was told survives,
 * but the chat page stops showing the replies from the previous conversation.
 * The cursor is a count rather than a timestamp so that it is exact even when
 * the clock is frozen (CHS_NOW) and several entries share one timestamp.
 */

export type OutboundSource = "assistant" | "dispatcher";

export interface OutboundMessage {
  ts: string;
  case_id: string;
  ticket_id: string | null;
  to_phone: string;
  language: string;
  source: OutboundSource;
  text: string;
  /** Which fixed fallback was used, when the text was not generated. */
  fallback: string | null;
}

export interface Outbox {
  append: (message: OutboundMessage) => void;
  /** Every message ever sent, for any case. The audit answer. */
  read: () => OutboundMessage[];
  /** What this case's current conversation was told. The chat page's answer. */
  forCase: (caseId: string) => OutboundMessage[];
  /** Hides this case's replies so far from `forCase`. Deletes nothing. */
  startNewConversation: (caseId: string) => void;
  file: string;
}

export function createOutbox(config: Config = getConfig()): Outbox {
  const file = path.join(config.paths.data, "outbox.jsonl");
  const cursorFile = path.join(config.paths.data, "outbox-cursors.json");

  function readCursors(): Record<string, number> {
    if (!fs.existsSync(cursorFile)) return {};
    try {
      const parsed: unknown = JSON.parse(fs.readFileSync(cursorFile, "utf8"));
      return typeof parsed === "object" && parsed !== null
        ? (parsed as Record<string, number>)
        : {};
    } catch {
      // A damaged cursor file must not hide a conversation: show everything.
      return {};
    }
  }

  function read(): OutboundMessage[] {
    if (!fs.existsSync(file)) return [];
    return fs
      .readFileSync(file, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as OutboundMessage);
  }

  return {
    file,
    read,

    append(message) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.appendFileSync(file, `${JSON.stringify(message)}\n`, "utf8");
    },

    forCase(caseId) {
      const all = read().filter((message) => message.case_id === caseId);
      // slice() past the end gives [], so a cursor left over from a cleared
      // data folder cannot throw.
      return all.slice(readCursors()[caseId] ?? 0);
    },

    startNewConversation(caseId) {
      const cursors = readCursors();
      cursors[caseId] = read().filter((message) => message.case_id === caseId).length;
      fs.mkdirSync(path.dirname(cursorFile), { recursive: true });
      fs.writeFileSync(cursorFile, `${JSON.stringify(cursors, null, 2)}\n`, "utf8");
    },
  };
}
