import { describe, expect, it } from "vitest";
import { intake } from "../src/core/partA/intake.ts";
import { fakeLlmClient } from "./helpers/partA.ts";

/**
 * A photo or a voice note with words typed beside it. WhatsApp sends that as
 * one message, so the words must reach the model with the file, not be lost.
 */

const BYTES = new Uint8Array([1, 2, 3]);

function readablePhoto() {
  return fakeLlmClient({
    structured: () => ({
      readable: true,
      image_kind: "nameplate",
      description_en: "A nameplate on an outdoor unit.",
      serial_number: "VRF-HD-4410",
      brand: null,
      model: null,
      equipment_type: null,
      error_codes: [],
      status_text: null,
      readings: [],
      unreadable_reason: null,
    }),
  });
}

describe("a photo sent with a caption", () => {
  it("shows the model the words as well as the photo", async () => {
    const result = await intake(
      { type: "image", fileName: "plate.png", bytes: BYTES, caption: "Compressor stopped" },
      readablePhoto(),
    );

    expect(result.modelText).toContain("Compressor stopped");
    expect(result.modelText).toContain("VRF-HD-4410");
    // The ticket's record of what the customer said keeps their own words.
    expect(result.originalText).toContain("Compressor stopped");
    expect(result.problem).toBeNull();
  });

  it("is still answerable when the photo itself could not be read", async () => {
    const llm = fakeLlmClient({
      structured: () => ({
        readable: false,
        image_kind: "other",
        description_en: "",
        serial_number: null,
        brand: null,
        model: null,
        equipment_type: null,
        error_codes: [],
        status_text: null,
        readings: [],
        unreadable_reason: "too blurry",
      }),
    });

    const result = await intake(
      { type: "image", fileName: "blur.png", bytes: BYTES, caption: "Our AC is not cooling" },
      llm,
    );

    // No fixed fallback: there are words to answer.
    expect(result.problem).toBeNull();
    expect(result.modelText).toContain("Our AC is not cooling");
    // But the model is told the photo failed, and the ticket keeps it too.
    expect(result.modelText).toContain("too blurry");
    expect(result.attachment?.problem).toBe("too blurry");
  });

  it("carries the language signal a photo cannot have", async () => {
    const result = await intake(
      { type: "image", fileName: "plate.png", bytes: BYTES, caption: "مرحبا، المكيف لا يبرد" },
      readablePhoto(),
    );

    // resolveReplyLanguage reads originalText, so the caption has to be in it.
    expect(result.originalText).toContain("المكيف");
  });

  it("changes nothing when there is no caption", async () => {
    const withBlank = await intake(
      { type: "image", fileName: "plate.png", bytes: BYTES, caption: "   " },
      readablePhoto(),
    );
    const without = await intake({ type: "image", fileName: "plate.png", bytes: BYTES }, readablePhoto());

    expect(withBlank).toEqual(without);
  });
});

describe("what the customer is shown as their own message", () => {
  it("is the caption, not our reading of the photo", async () => {
    const result = await intake(
      { type: "image", fileName: "plate.png", bytes: BYTES, caption: "Compressor stopped" },
      readablePhoto(),
    );

    expect(result.customerText).toBe("Compressor stopped");
    expect(result.customerText).not.toContain("nameplate");
    // Nor does our reading of the photo reach the ticket's record of what the
    // customer said. It is attributed to the attachment instead.
    expect(result.originalText).toBe("Compressor stopped");
    expect(result.attachment?.description_en).toBe("A nameplate on an outdoor unit.");
  });

  it("is empty for a photo sent on its own, because the customer wrote nothing", async () => {
    const result = await intake({ type: "image", fileName: "plate.png", bytes: BYTES }, readablePhoto());

    expect(result.customerText).toBe("");
    expect(result.originalText).toBe("");
    expect(result.attachment?.description_en).toBe("A nameplate on an outdoor unit.");
  });

  it("is the transcript for a voice note: those are the customer's own words", async () => {
    const llm = fakeLlmClient({
      structured: () => ({
        is_clear: true,
        language: "ur",
        transcript_original: "کمپریسر بند ہے",
        transcript_en: "The compressor has stopped",
        unclear_reason: null,
      }),
    });

    const result = await intake({ type: "voice", fileName: "note.m4a", bytes: BYTES }, llm);

    expect(result.customerText).toBe("کمپریسر بند ہے");
    // The English is for the ticket's readers, not for the sender's own bubble.
    expect(result.customerText).not.toContain("The compressor has stopped");
  });

  it("is only the typed words when the file could not be used at all", async () => {
    const result = await intake(
      { type: "image", fileName: "huge.png", bytes: new Uint8Array(11 * 1024 * 1024), caption: "AC is dead" },
      readablePhoto(),
    );

    expect(result.customerText).toBe("AC is dead");
    expect(result.customerText).not.toContain("too large");
  });
});

describe("a voice note sent with a caption", () => {
  it("keeps both the transcript and the words", async () => {
    const llm = fakeLlmClient({
      structured: () => ({
        is_clear: true,
        language: "ur",
        transcript_original: "کمپریسر بند ہے",
        transcript_en: "The compressor has stopped",
        unclear_reason: null,
      }),
    });

    const result = await intake(
      { type: "voice", fileName: "note.m4a", bytes: BYTES, caption: "Photos to follow" },
      llm,
    );

    expect(result.modelText).toContain("Photos to follow");
    expect(result.modelText).toContain("The compressor has stopped");
    expect(result.language).toBe("ur");
  });
});
