/**
 * Dispatcher desk hours, in Dubai time. The clock is injectable because the
 * current time ends up inside the conversation system prompt: a frozen clock
 * is what makes a recorded run replayable, and what makes "it is Friday
 * 17:00" testable without waiting for Friday.
 */

import { getConfig } from "../shared/config.ts";

export const DESK_TIMEZONE = "Asia/Dubai";
const OPEN_HOUR = 8;
const CLOSE_HOUR = 17;
const WORKING_DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri"];

export interface Clock {
  now: () => Date;
}

export type DeskStatus = "open" | "closed";

/**
 * Intl does the timezone arithmetic, so we never hard-code the +04 offset and
 * nothing breaks if the rules ever change.
 */
const dubaiFormatter = new Intl.DateTimeFormat("en-GB", {
  timeZone: DESK_TIMEZONE,
  weekday: "short",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

interface DubaiParts {
  weekday: string;
  year: string;
  month: string;
  day: string;
  hour: string;
  minute: string;
}

function dubaiParts(when: Date): DubaiParts {
  const parts = dubaiFormatter.formatToParts(when);
  const pick = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((part) => part.type === type)?.value ?? "";

  return {
    weekday: pick("weekday"),
    year: pick("year"),
    month: pick("month"),
    day: pick("day"),
    hour: pick("hour"),
    minute: pick("minute"),
  };
}

/** Mon-Fri 08:00-17:00. 17:00 itself is closed: the desk shuts at five. */
export function deskStatus(when: Date): DeskStatus {
  const { weekday, hour } = dubaiParts(when);
  if (!WORKING_DAYS.includes(weekday)) return "closed";

  const hourNumber = Number(hour);
  if (!Number.isFinite(hourNumber)) return "closed";
  return hourNumber >= OPEN_HOUR && hourNumber < CLOSE_HOUR ? "open" : "closed";
}

/** The exact string the conversation prompt expects for {{now_dubai}}. */
export function formatDubai(when: Date): string {
  const { year, month, day, hour, minute } = dubaiParts(when);
  return `${year}-${month}-${day} ${hour}:${minute} (${DESK_TIMEZONE})`;
}

/** Date only, for a dispatcher visit slot. */
export function formatDubaiDate(when: Date): string {
  const { year, month, day } = dubaiParts(when);
  return `${year}-${month}-${day}`;
}

export function createClock(override?: string): Clock {
  const raw = override?.trim() ?? "";
  if (!raw) return { now: () => new Date() };

  const fixed = new Date(raw);
  if (Number.isNaN(fixed.getTime())) {
    throw new Error(`Invalid time override: "${raw}". Use an ISO 8601 date-time.`);
  }
  return { now: () => new Date(fixed.getTime()) };
}

export function getClock(): Clock {
  return createClock(getConfig().nowOverride);
}
