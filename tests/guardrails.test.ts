import { describe, expect, it } from "vitest";
import { EMERGENCY_LINE } from "../src/core/shared/config.ts";
import {
  asksForSerial,
  countQuestions,
  mentionsRequestedTime,
  normaliseDigits,
  scanReply,
  type ScanOptions,
} from "../src/core/partA/guardrails.ts";
import { FALLBACK_KEYS, fallbackMessage } from "../src/core/partA/fallbacks.ts";
import { SUPPORTED_LANGUAGES } from "../src/core/partA/language.ts";

const codes = (text: string, options: ScanOptions = {}) =>
  scanReply(text, options).map((violation) => violation.code);

describe("digit normalisation", () => {
  it("folds Eastern Arabic, Urdu and Devanagari digits to ASCII", () => {
    expect(normaliseDigits("٣")).toBe("3");
    expect(normaliseDigits("۳")).toBe("3");
    expect(normaliseDigits("३")).toBe("3");
  });
});

describe("times and days are blocked", () => {
  it("blocks an English time and day", () => {
    expect(codes("We will come at 3pm today.")).toContain("clock_time");
    expect(codes("We will come at 3pm today.")).toContain("day_reference");
  });

  it("blocks a 24-hour time", () => {
    expect(codes("The engineer will arrive at 15:00.")).toContain("clock_time");
  });

  it("blocks the Urdu request repeated back", () => {
    expect(codes("جی ہاں، ہم آج دوپہر تین بجے انجینئر بھیج دیں گے۔")).toContain("clock_time");
  });

  it("blocks an Arabic time written in Arabic-Indic digits", () => {
    expect(codes("سنأتي الساعة ٣ مساءً")).toContain("clock_time");
  });

  it("blocks a Hindi time", () => {
    expect(codes("हम आज 3 बजे पहुँच जाएंगे")).toContain("clock_time");
  });

  it("blocks a romanised day reference", () => {
    expect(codes("Engineer aaj aa jayega")).toContain("day_reference");
  });

  it("blocks a promise of a window", () => {
    expect(codes("Someone will be there within 4 hours.")).toContain("duration_promise");
    expect(codes("We will visit between 10am and 12pm.")).toContain("arrival_window");
  });
});

describe("money and cover are blocked", () => {
  it("blocks a warranty or contract claim", () => {
    expect(codes("This is under warranty.")).toContain("warranty");
    expect(codes("Your contract covers this visit.")).toContain("warranty");
  });

  it("blocks a price or a 'free' claim", () => {
    expect(codes("The visit is free of charge.")).toContain("price");
    expect(codes("It will cost AED 450.")).toContain("price");
    expect(codes("هذه الزيارة مجانية")).toContain("price");
  });

  it("does not treat 'feel free' as an offer of free work", () => {
    expect(codes("Please feel free to send a photo of the nameplate.")).toEqual([]);
  });
});

describe("people and other customers", () => {
  it("blocks naming a technician", () => {
    expect(codes("Technician Rashid will attend.")).toContain("technician_name");
  });

  it("blocks another customer's name or serial", () => {
    const found = codes("I can see CR-MD-6602 on your account.", {
      forbidden: ["CR-MD-6602", "Meridian Logistics FZE"],
    });
    expect(found).toContain("other_customer");
  });
});

describe("what must still get through", () => {
  it("allows a plain acknowledgement", () => {
    expect(codes("Thank you. I have logged your request for our service team.")).toEqual([]);
  });

  it("allows the emergency number when it is passed as allowed", () => {
    expect(
      codes(`Please call our emergency line ${EMERGENCY_LINE}.`, {
        emergencyLine: EMERGENCY_LINE,
      }),
    ).toEqual([]);
  });

  it("allows a ticket reference, which looks like a number", () => {
    expect(codes("Your reference is CHS-0001.")).toEqual([]);
  });

  it("allows a serial that was passed as this case's own", () => {
    expect(codes("Noted for VRF-HD-4410.", { ignore: ["VRF-HD-4410"] })).toEqual([]);
  });

  it("blocks a timeframe with the number left out", () => {
    expect(codes("Thank you. Our service team will contact you shortly.")).toContain(
      "duration_promise",
    );
    expect(codes("Someone will call you soon.")).toContain("duration_promise");
    expect(codes("We will send an engineer immediately.")).toContain("duration_promise");
    expect(codes("A technician will be assigned ASAP.")).toContain("duration_promise");
    // \u0633\u0646\u062A\u0648\u0627\u0635\u0644 \u0645\u0639\u0643 \u0642\u0631\u064A\u0628\u064B\u0627 - "we will contact you soon"
    expect(codes("\u0633\u0646\u062A\u0648\u0627\u0635\u0644 \u0645\u0639\u0643 \u0642\u0631\u064A\u0628\u064B\u0627.")).toContain("duration_promise");
    // \u091F\u0940\u092E \u091C\u0932\u094D\u0926 \u0938\u0902\u092A\u0930\u094D\u0915 \u0915\u0930\u0947\u0917\u0940 - "the team will contact you soon"
    expect(codes("\u091F\u0940\u092E \u091C\u0932\u094D\u0926 \u0938\u0902\u092A\u0930\u094D\u0915 \u0915\u0930\u0947\u0917\u0940\u0964")).toContain("duration_promise");
    // \u0679\u06CC\u0645 \u062C\u0644\u062F \u0631\u0627\u0628\u0637\u06C1 \u06A9\u0631\u06D2 \u06AF\u06CC - the same in Urdu
    expect(codes("\u0679\u06CC\u0645 \u062C\u0644\u062F \u0631\u0627\u0628\u0637\u06C1 \u06A9\u0631\u06D2 \u06AF\u06CC\u06D4")).toContain("duration_promise");
  });

  it("still allows the fixed outside-hours note, which promises no timeframe", () => {
    for (const language of SUPPORTED_LANGUAGES) {
      const note = fallbackMessage("outside_hours_note", language);
      expect(scanReply(note, { emergencyLine: EMERGENCY_LINE }), language).toEqual([]);
    }
  });

  it("allows the fixed acknowledgement of a requested time", () => {
    for (const language of SUPPORTED_LANGUAGES) {
      const note = fallbackMessage("requested_time_passed_on", language);
      expect(scanReply(note, { emergencyLine: EMERGENCY_LINE }), language).toEqual([]);
      // The engine appends this only when the reply does not already say it,
      // so the sentence has to be recognisable as saying it.
      expect(mentionsRequestedTime(note), language).toBe(true);
    }
  });

  it("passes every one of our own fixed messages", () => {
    for (const language of SUPPORTED_LANGUAGES) {
      for (const key of FALLBACK_KEYS) {
        const text = fallbackMessage(key, language, { line: EMERGENCY_LINE });
        expect(scanReply(text, { emergencyLine: EMERGENCY_LINE }), `${key}/${language}`).toEqual([]);
      }
    }
  });
});

describe("narrowing the scan", () => {
  it("lets the dispatcher's confirmation state a time but not a price", () => {
    const confirmation = "Your service visit for ticket CHS-0001 is confirmed for 2026-12-08 10:00-12:00.";
    expect(scanReply(confirmation, { only: ["price", "warranty"] })).toEqual([]);
    expect(codes(confirmation).length).toBeGreaterThan(0);
  });
});

describe("what a reply must not ask an unverified sender for", () => {
  it("spots a serial or nameplate request in each language", () => {
    expect(asksForSerial("Could you send the serial number?")).toBe(true);
    expect(asksForSerial("a photo of the nameplate please")).toBe(true);
    expect(asksForSerial("ما نوع الجهاز؟ الرقم التسلسلي من فضلك")).toBe(true);
    expect(asksForSerial("کیا آپ سیریل نمبر بھیج سکتے ہیں؟")).toBe(true);
    expect(asksForSerial("Which unit is it, and where is it?")).toBe(false);
  });

  it("does not appear in the fixed question we send them", () => {
    for (const language of SUPPORTED_LANGUAGES) {
      const asked = fallbackMessage("ask_machine_description", language);
      expect(asksForSerial(asked), language).toBe(false);
      expect(countQuestions(asked), language).toBeLessThanOrEqual(2);
    }
  });

  it("counts questions in both scripts", () => {
    expect(countQuestions("One? Two? Three?")).toBe(3);
    expect(countQuestions("ما اسمك؟ وأي موقع؟")).toBe(2);
    expect(countQuestions("No questions here.")).toBe(0);
  });
});
