import { describe, expect, it } from "vitest";
import {
  detectScriptLanguage,
  normaliseLanguageCode,
  resolveReplyLanguage,
} from "../src/core/partA/language.ts";

describe("detectScriptLanguage", () => {
  it("reads Devanagari as Hindi", () => {
    expect(detectScriptLanguage("हमारा एसी काम नहीं कर रहा")).toBe("hi");
  });

  it("reads plain Arabic script as Arabic", () => {
    expect(detectScriptLanguage("المكيف عندنا ما يبرّد")).toBe("ar");
  });

  it("reads Urdu-only letters as Urdu, not Arabic", () => {
    expect(detectScriptLanguage("ہمارا ایئر کمپریسر بند ہو گیا ہے")).toBe("ur");
  });

  it("gives no answer for Latin text, which could be anything", () => {
    expect(detectScriptLanguage("mera AC kaam nahi kar raha")).toBeNull();
    expect(detectScriptLanguage("VRF-HD-4410")).toBeNull();
  });
});

describe("normaliseLanguageCode", () => {
  it("trims a region and lower-cases", () => {
    expect(normaliseLanguageCode("EN-GB")).toBe("en");
  });

  it("maps three-letter codes we expect", () => {
    expect(normaliseLanguageCode("urd")).toBe("ur");
  });

  it("treats the transcriber's 'unknown' as no answer", () => {
    expect(normaliseLanguageCode("unknown")).toBeNull();
    expect(normaliseLanguageCode("und")).toBeNull();
    expect(normaliseLanguageCode("")).toBeNull();
    expect(normaliseLanguageCode(null)).toBeNull();
  });
});

describe("resolveReplyLanguage", () => {
  it("lets the script override what the model reported", () => {
    expect(resolveReplyLanguage({ text: "المكيف لا يبرد", reported: "en" })).toBe("ar");
  });

  it("uses the reported language when the script says nothing", () => {
    expect(resolveReplyLanguage({ text: "AC not working", reported: "en" })).toBe("en");
  });

  it("falls back to the previous turn, then the record, then English", () => {
    expect(resolveReplyLanguage({ previous: "ur", recordPreference: "en" })).toBe("ur");
    expect(resolveReplyLanguage({ recordPreference: "hi" })).toBe("hi");
    expect(resolveReplyLanguage({})).toBe("en");
  });

  it("answers an unintelligible voice note in the record's language", () => {
    expect(
      resolveReplyLanguage({ text: "", reported: "unknown", recordPreference: "hi" }),
    ).toBe("hi");
  });
});
