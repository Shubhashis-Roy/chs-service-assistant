import { describe, expect, it } from "vitest";
import type { Part } from "@google/genai";
import { __testing } from "../src/core/shared/gemini.ts";
import type { ChatTurn } from "../src/core/shared/provider.ts";

const { readParts, toContents } = __testing;

/**
 * The SDK contract that the 400 was about. `response.text` and
 * `response.functionCalls` drop the thought signature, so these two functions
 * read and write parts by hand - and that is what has to be pinned.
 */

describe("reading a response's parts", () => {
  it("keeps the signature that came with each function call", () => {
    const parts: Part[] = [
      { functionCall: { name: "get_sender_profile", args: {} }, thoughtSignature: "sig-123" },
      { functionCall: { name: "find_machine", args: { serial: "X-1" } }, thoughtSignature: "sig-456" },
    ];

    const read = readParts(parts);

    expect(read.toolCalls).toEqual([
      { name: "get_sender_profile", args: {}, thoughtSignature: "sig-123" },
      { name: "find_machine", args: { serial: "X-1" }, thoughtSignature: "sig-456" },
    ]);
    expect(read.text).toBeNull();
  });

  it("skips the model's private reasoning but keeps the answer", () => {
    const parts: Part[] = [
      { text: "The customer is probably...", thought: true, thoughtSignature: "thinking" },
      { text: "Thank you, " },
      { text: "I have logged that." },
    ];

    const read = readParts(parts);

    expect(read.text).toBe("Thank you, I have logged that.");
    expect(read.textThoughtSignature).toBeUndefined();
  });

  it("keeps a signature that arrived on the answer itself", () => {
    const read = readParts([{ text: "Thank you.", thoughtSignature: "sig-text" }]);
    expect(read.textThoughtSignature).toBe("sig-text");
  });

  it("returns text and calls together, the case response.text warns about", () => {
    const read = readParts([
      { text: "Let me check that." },
      { functionCall: { name: "find_machine", args: {} }, thoughtSignature: "sig-789" },
    ]);

    expect(read.text).toBe("Let me check that.");
    expect(read.toolCalls[0]?.thoughtSignature).toBe("sig-789");
  });

  it("copes with a candidate that has no parts at all", () => {
    expect(readParts(undefined)).toEqual({ text: null, toolCalls: [] });
  });

  it("invents nothing when the model sent no signature", () => {
    const read = readParts([{ functionCall: { name: "update_case", args: { a: 1 } } }]);
    expect(read.toolCalls[0]).toEqual({ name: "update_case", args: { a: 1 } });
    expect("thoughtSignature" in (read.toolCalls[0] ?? {})).toBe(false);
  });
});

describe("sending a model turn back", () => {
  it("puts each signature back on its own function-call part, in order", () => {
    const turns: ChatTurn[] = [
      { role: "user", text: "The unit is not cooling." },
      {
        role: "model",
        text: "Let me check.",
        textThoughtSignature: "sig-text",
        toolCalls: [
          { name: "get_sender_profile", args: {}, thoughtSignature: "sig-123" },
          { name: "find_machine", args: { serial: "X-1" }, thoughtSignature: "sig-456" },
        ],
      },
    ];

    const parts = toContents(turns)[1]?.parts ?? [];

    expect(parts).toEqual([
      { text: "Let me check.", thoughtSignature: "sig-text" },
      { functionCall: { name: "get_sender_profile", args: {} }, thoughtSignature: "sig-123" },
      { functionCall: { name: "find_machine", args: { serial: "X-1" } }, thoughtSignature: "sig-456" },
    ]);
  });

  it("omits the field entirely when there is no signature to send", () => {
    const parts = toContents([
      { role: "model", text: "Thank you.", toolCalls: [{ name: "update_case", args: {} }] },
    ])[0]?.parts ?? [];

    expect(parts).toEqual([
      { text: "Thank you." },
      { functionCall: { name: "update_case", args: {} } },
    ]);
  });

  it("still sends tool results back under the user role", () => {
    const contents = toContents([{ role: "tool", results: [{ name: "find_machine", result: { found: false } }] }]);
    expect(contents[0]?.role).toBe("user");
    expect(contents[0]?.parts?.[0]?.functionResponse?.name).toBe("find_machine");
  });
});
