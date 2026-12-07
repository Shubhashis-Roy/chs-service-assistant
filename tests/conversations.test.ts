import fs from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Config } from "../src/core/shared/config.ts";
import { caseIdFromPhone } from "../src/core/partA/caseState.ts";
import { createConversations } from "../src/core/partA/conversations.ts";
import { makeTmpDir, partAConfig } from "./helpers/partA.ts";

let tmp: string;
let config: Config;

beforeEach(() => {
  tmp = makeTmpDir("chs-conv-");
  config = partAConfig(tmp);
});

afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("which conversation a number is in", () => {
  const PHONE = "+971500000101";

  it("starts on the plain id, so nothing already on disk needs migrating", () => {
    expect(createConversations(config).current(PHONE)).toBe(caseIdFromPhone(PHONE));
  });

  it("moves to a new id on a new conversation, and stays there", () => {
    const conversations = createConversations(config);
    const first = conversations.current(PHONE);

    const second = conversations.start(PHONE);
    expect(second).not.toBe(first);
    expect(conversations.current(PHONE)).toBe(second);

    const third = conversations.start(PHONE);
    expect(third).not.toBe(second);
    expect(conversations.current(PHONE)).toBe(third);
  });

  it("survives a restart, because the chat page asks by phone number", () => {
    const started = createConversations(config).start(PHONE);
    // A fresh instance is what the next request gets.
    expect(createConversations(config).current(PHONE)).toBe(started);
  });

  it("moves one number without touching another", () => {
    const conversations = createConversations(config);
    const other = conversations.current("+971500000102");
    conversations.start(PHONE);
    expect(conversations.current("+971500000102")).toBe(other);
  });

  it("produces ids that are still safe as file names", () => {
    const conversations = createConversations(config);
    for (let i = 0; i < 3; i += 1) {
      expect(conversations.start(PHONE)).toMatch(/^[A-Za-z0-9_-]+$/);
    }
  });
});
