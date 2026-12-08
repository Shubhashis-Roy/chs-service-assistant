import { describe, expect, it } from "vitest";
import { EMERGENCY_LINE } from "../src/core/shared/config.ts";
import { createCase, applyFacts, type CaseState } from "../src/core/partA/caseState.ts";
import {
  applySafetyRules,
  containsEmergencyLine,
  detectSafetyKeyword,
  ensureSafetyMessage,
} from "../src/core/partA/safety.ts";

function blankCase(): CaseState {
  return createCase({
    caseId: "case-safety",
    senderPhone: "+971500000101",
    verified: true,
    knownButNotAuthorised: false,
    customerId: "C-1001",
    contactNameOnRecord: "Someone",
    recordLanguage: "en",
    now: new Date("2026-12-07T09:30:00+04:00"),
  });
}

describe("detectSafetyKeyword", () => {
  it("catches a burning smell in English", () => {
    expect(detectSafetyKeyword("There is a burning smell from the unit")).not.toBeNull();
  });

  it("catches smoke in Arabic, Hindi and Urdu", () => {
    expect(detectSafetyKeyword("يوجد دخان من الجهاز")).not.toBeNull();
    expect(detectSafetyKeyword("मशीन से धुआं आ रहा है")).not.toBeNull();
    expect(detectSafetyKeyword("مشین سے دھواں نکل رہا ہے")).not.toBeNull();
  });

  it("catches romanised Hindi/Urdu", () => {
    expect(detectSafetyKeyword("unit se dhuan aa raha hai")).not.toBeNull();
  });

  it("only treats water as a risk next to electrics", () => {
    expect(detectSafetyKeyword("there is water dripping from the indoor unit")).toBeNull();
    expect(detectSafetyKeyword("water is leaking onto the electrical panel")).not.toBeNull();
  });

  it("does not fire on an ordinary cooling complaint", () => {
    expect(detectSafetyKeyword("the room is not cooling since this morning")).toBeNull();
  });
});

describe("applySafetyRules", () => {
  it("forces P1 even when the model suggested something milder", () => {
    const mild = applyFacts(blankCase(), { urgencySuggested: "P3" });
    const next = applySafetyRules(mild, ["I can smell burning from the unit"]);

    expect(next.facts.safetyConcern).toBe(true);
    expect(next.facts.urgencySuggested).toBe("P1");
    expect(next.notes.join(" ")).toContain("raised to P1");
  });

  it("escalates when the model flags safety even with no keyword", () => {
    const flagged = applyFacts(blankCase(), { safetyConcern: true, urgencySuggested: "P4" });
    const next = applySafetyRules(flagged, ["the unit is making a noise"]);

    expect(next.facts.urgencySuggested).toBe("P1");
  });

  it("leaves an ordinary case alone", () => {
    const next = applySafetyRules(blankCase(), ["the room is warm"]);
    expect(next.facts.safetyConcern).toBe(false);
    expect(next.facts.urgencySuggested).toBeNull();
  });
});

describe("the emergency line reaches the customer", () => {
  it("recognises the number in Arabic-Indic digits", () => {
    const arabicDigits = EMERGENCY_LINE.replace(/\d/g, (digit) =>
      String.fromCodePoint(0x0660 + Number(digit)),
    );
    expect(containsEmergencyLine(arabicDigits)).toBe(true);
  });

  it("appends our own safety text when the model left the line out", () => {
    const appended = ensureSafetyMessage("Please keep everyone away.", "en");
    expect(appended).toContain(EMERGENCY_LINE);
  });

  it("leaves a reply that already has the line unchanged", () => {
    const reply = `Call our emergency line ${EMERGENCY_LINE}.`;
    expect(ensureSafetyMessage(reply, "en")).toBe(reply);
  });
});
