import { describe, expect, it } from "vitest";
import { createClock, deskStatus, formatDubai } from "../src/core/partA/hours.ts";

/** Dubai is UTC+4 all year, so these instants are unambiguous. */
const dubai = (iso: string) => new Date(`${iso}+04:00`);

describe("deskStatus", () => {
  it("is open inside Monday to Friday 08:00-17:00", () => {
    expect(deskStatus(dubai("2026-12-07T09:30:00"))).toBe("open"); // Monday
    expect(deskStatus(dubai("2026-12-11T08:00:00"))).toBe("open"); // Friday, opening
    expect(deskStatus(dubai("2026-12-11T16:59:00"))).toBe("open");
  });

  it("is closed at 17:00 on the dot", () => {
    expect(deskStatus(dubai("2026-12-11T17:00:00"))).toBe("closed");
  });

  it("is closed before opening", () => {
    expect(deskStatus(dubai("2026-12-07T07:59:00"))).toBe("closed");
  });

  it("is closed at the weekend", () => {
    expect(deskStatus(dubai("2026-12-12T10:00:00"))).toBe("closed"); // Saturday
    expect(deskStatus(dubai("2026-12-13T10:00:00"))).toBe("closed"); // Sunday
  });

  it("uses Dubai time, not the machine's timezone", () => {
    // 05:30 UTC is 09:30 in Dubai: open, wherever the test runs.
    expect(deskStatus(new Date("2026-12-07T05:30:00Z"))).toBe("open");
    // 21:00 UTC Sunday is 01:00 Monday in Dubai: still closed.
    expect(deskStatus(new Date("2026-12-06T21:00:00Z"))).toBe("closed");
  });
});

describe("formatDubai", () => {
  it("prints the format the prompt expects", () => {
    expect(formatDubai(new Date("2026-12-07T05:30:00Z"))).toBe("2026-12-07 09:30 (Asia/Dubai)");
  });
});

describe("createClock", () => {
  it("freezes time when an override is given", () => {
    const clock = createClock("2026-12-07T09:30:00+04:00");
    expect(clock.now().toISOString()).toBe(clock.now().toISOString());
    expect(formatDubai(clock.now())).toBe("2026-12-07 09:30 (Asia/Dubai)");
  });

  it("uses the real clock when there is no override", () => {
    expect(createClock("").now().getTime()).toBeGreaterThan(0);
  });

  it("refuses a time it cannot parse, rather than silently using now", () => {
    expect(() => createClock("yesterday afternoon")).toThrow(/Invalid time override/);
  });
});
