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
  read: () => OutboundMessage[];
  forCase: (caseId: string) => OutboundMessage[];
  file: string;
}

export function createOutbox(config: Config = getConfig()): Outbox {
  const file = path.join(config.paths.data, "outbox.jsonl");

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
      return read().filter((message) => message.case_id === caseId);
    },
  };
}
