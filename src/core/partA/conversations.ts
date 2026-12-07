import fs from "node:fs";
import path from "node:path";
import { getConfig, type Config } from "../shared/config.ts";
import { caseIdFromPhone } from "./caseState.ts";

/**
 * Which conversation a phone number is currently in.
 *
 * "New conversation" has to start a genuinely new case rather than wipe the
 * old one, for two reasons. The dispatcher may already be working on the
 * first ticket, and deleting it under them - or silently overwriting it when
 * the next ticket is queued under the same case id - loses a real service
 * request. And the chat page asks for a conversation by phone number, so
 * without a pointer it would keep finding the old one.
 *
 * The first conversation keeps the plain id from the phone number, so nothing
 * that existed before this file needs migrating.
 */

interface Pointers {
  [phone: string]: number;
}

export interface Conversations {
  /** The case id this phone number is talking in right now. */
  current: (phone: string) => string;
  /** Moves the phone number to a fresh case id and returns it. */
  start: (phone: string) => string;
  file: string;
}

export function createConversations(config: Config = getConfig()): Conversations {
  const file = path.join(config.paths.data, "conversations.json");

  function read(): Pointers {
    if (!fs.existsSync(file)) return {};
    try {
      const parsed: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
      return typeof parsed === "object" && parsed !== null ? (parsed as Pointers) : {};
    } catch {
      // A damaged pointer file sends everyone back to their first
      // conversation, which is wrong but harmless; losing the file should
      // not take the chat page down.
      return {};
    }
  }

  function idFor(phone: string, number: number): string {
    const base = caseIdFromPhone(phone);
    return number <= 1 ? base : `${base}-${number}`;
  }

  return {
    file,

    current(phone) {
      return idFor(phone, read()[phone] ?? 1);
    },

    start(phone) {
      const pointers = read();
      const next = (pointers[phone] ?? 1) + 1;
      pointers[phone] = next;
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, `${JSON.stringify(pointers, null, 2)}\n`, "utf8");
      return idFor(phone, next);
    },
  };
}
