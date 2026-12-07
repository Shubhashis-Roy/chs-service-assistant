import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createLlmClient } from "../src/core/shared/llm.ts";
import { RecordingMissingError } from "../src/core/shared/errors.ts";
import { createNullLogger } from "../src/core/shared/logger.ts";
import { recordingKey } from "../src/core/shared/replay.ts";
import type { ProviderRequest } from "../src/core/shared/provider.ts";
import { fakeProvider, testConfig, textResult } from "./helpers/fakes.ts";

let tmp: string;

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "chs-replay-"));
});

afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

function configIn(mode: "live" | "record" | "replay", overrides = {}) {
  const config = testConfig({ llmMode: mode, ...overrides });
  config.paths = { ...config.paths, recordings: tmp, logs: tmp };
  return config;
}

function client(mode: "live" | "record" | "replay", provider = fakeProvider([textResult("hi")]), overrides = {}) {
  return createLlmClient({
    config: configIn(mode, overrides),
    provider,
    logger: createNullLogger(),
    rateLimiter: { acquire: async () => undefined },
    sleep: async () => undefined,
  });
}

const request: ProviderRequest = {
  step: "chat",
  model: "a-model",
  turns: [{ role: "user", text: "hello" }],
  timeoutMs: 1000,
};

describe("recording key", () => {
  it("ignores the model, so switching models still finds the recording", () => {
    expect(recordingKey(request)).toBe(recordingKey({ ...request, model: "another-model" }));
  });

  it("changes when the prompt changes", () => {
    expect(recordingKey(request)).not.toBe(
      recordingKey({ ...request, turns: [{ role: "user", text: "different" }] }),
    );
  });

  it("changes when the prompt version changes, so an edited prompt cannot replay an old answer", () => {
    expect(recordingKey({ ...request, promptVersion: "aaaaaaaaaaaa" })).not.toBe(
      recordingKey({ ...request, promptVersion: "bbbbbbbbbbbb" }),
    );
  });

  it("changes when the attached file changes, without storing the bytes", () => {
    const withFile = (byte: number): ProviderRequest => ({
      ...request,
      turns: [
        {
          role: "user",
          text: "look",
          files: [{ bytes: new Uint8Array([byte]), mimeType: "audio/ogg", name: "v.ogg" }],
        },
      ],
    });

    expect(recordingKey(withFile(1))).not.toBe(recordingKey(withFile(2)));
  });
});

describe("record then replay", () => {
  it("replays the recorded response and makes no provider call", async () => {
    const recorder = fakeProvider([textResult("recorded answer")]);
    await client("record", recorder).generateText({ step: "chat", prompt: "hello" });
    expect(recorder.calls).toHaveLength(1);

    const replayer = fakeProvider([textResult("should never be used")]);
    const replayed = await client("replay", replayer).generateText({
      step: "chat",
      prompt: "hello",
    });

    expect(replayed).toBe("recorded answer");
    expect(replayer.calls).toHaveLength(0);
  });

  it("writes the file under recordings/<step>/ and keeps file bytes out of it", async () => {
    const file = { bytes: new Uint8Array([1, 2, 3, 4]), mimeType: "audio/ogg", name: "v.ogg" };
    await client("record", fakeProvider([textResult("transcribed")])).generateText({
      step: "transcribe",
      prompt: "listen",
      files: [file],
    });

    const dir = path.join(tmp, "transcribe");
    const [name] = fs.readdirSync(dir);
    const raw = fs.readFileSync(path.join(dir, name!), "utf8");

    expect(name).toMatch(/^[0-9a-f]{32}\.json$/);
    expect(raw).toContain("sha256");
    expect(raw).not.toContain("AQIDBA=="); // the base64 of the bytes
    expect(raw).not.toContain("test-key"); // the API key
  });

  it("replays a tool call with its thought signature, so round two still matches", async () => {
    const signed = {
      text: null,
      toolCalls: [{ name: "get_sender_profile", args: {}, thoughtSignature: "sig-123" }],
    };
    const tools = [{ name: "get_sender_profile", description: "x", parameters: {} }];

    const recorder = fakeProvider([signed]);
    const recorded = await client("record", recorder).chatWithTools({
      step: "chat",
      turns: [{ role: "user", text: "hello" }],
      tools,
    });
    expect(recorded.toolCalls[0]?.thoughtSignature).toBe("sig-123");

    // Replay hands back the same signature, so the follow-up request a
    // replayed run builds is byte-identical to the one that was recorded -
    // which is what keeps the second round's key stable.
    const replayer = fakeProvider([textResult("should never be used")]);
    const again = await client("replay", replayer).chatWithTools({
      step: "chat",
      turns: [{ role: "user", text: "hello" }],
      tools,
    });

    expect(again.toolCalls[0]?.thoughtSignature).toBe("sig-123");
    expect(replayer.calls).toHaveLength(0);

    const roundTwo: ProviderRequest = {
      ...request,
      turns: [{ role: "user", text: "hello" }, { role: "model", toolCalls: recorded.toolCalls }],
    };
    const roundTwoReplayed: ProviderRequest = {
      ...request,
      turns: [{ role: "user", text: "hello" }, { role: "model", toolCalls: again.toolCalls }],
    };
    expect(recordingKey(roundTwo)).toBe(recordingKey(roundTwoReplayed));
  });

  it("throws a clear error when the recording is missing", async () => {
    const attempt = client("replay").generateText({ step: "chat", prompt: "never recorded" });

    await expect(attempt).rejects.toBeInstanceOf(RecordingMissingError);
    await expect(attempt).rejects.toThrow(/LLM_MODE=record/);
  });

  it("works without an API key", async () => {
    await client("record", fakeProvider([textResult("answer")])).generateText({
      step: "chat",
      prompt: "hello",
    });

    const keyless = createLlmClient({
      config: configIn("replay", { geminiApiKey: "" }),
      // No provider at all: replay must never try to build one.
      logger: createNullLogger(),
      rateLimiter: { acquire: async () => undefined },
    });

    await expect(keyless.generateText({ step: "chat", prompt: "hello" })).resolves.toBe("answer");
  });
});
