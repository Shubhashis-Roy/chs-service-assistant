import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createRunLogger } from "../src/core/shared/logger.ts";
import { createLlmClient } from "../src/core/shared/llm.ts";
import { apiError, fakeProvider, testConfig, textResult } from "./helpers/fakes.ts";

let tmp: string;

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "chs-logs-"));
});

afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

function clientWithLogger(provider = fakeProvider([textResult("ok")])) {
  const config = testConfig();
  config.paths = { ...config.paths, logs: tmp, recordings: tmp };
  const logger = createRunLogger(tmp, "run-1");
  const instance = createLlmClient({
    config,
    provider,
    logger,
    rateLimiter: { acquire: async () => undefined },
    sleep: async () => undefined,
  });
  return { instance, logger };
}

describe("run log", () => {
  it("writes one JSONL line per LLM call with the facts a reviewer needs", async () => {
    const provider = fakeProvider([{ ...textResult("ok"), usage: { prompt: 10, output: 3, total: 13 } }]);
    const { instance, logger } = clientWithLogger(provider);

    await instance.generateText({ step: "chat", prompt: "hi" });

    const [entry, ...rest] = logger.read();
    expect(rest).toHaveLength(0);
    expect(entry).toMatchObject({
      event: "llm_call",
      step: "chat",
      model: "test-model",
      mode: "live",
      outcome: "ok",
      retries: 0,
      usage: { prompt: 10, output: 3, total: 13 },
    });
    expect(typeof entry!.durationMs).toBe("number");
    expect(entry!.ts).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it("records retries and the final error type when a call fails", async () => {
    const { instance, logger } = clientWithLogger(fakeProvider([apiError(503, "down")]));

    await expect(instance.generateText({ step: "chat", prompt: "hi" })).rejects.toThrow();

    const events = logger.read();
    expect(events.filter((entry) => entry.event === "llm_retry")).toHaveLength(3);
    expect(events.at(-1)).toMatchObject({
      event: "llm_call",
      outcome: "error",
      errorType: "LLMUnavailableError",
    });
  });

  it("never writes the API key", async () => {
    const { instance, logger } = clientWithLogger();
    await instance.generateText({ step: "chat", prompt: "hi" });

    expect(fs.readFileSync(logger.file, "utf8")).not.toContain("test-key");
  });

  it("leaves no file behind for a run that logs nothing", () => {
    const logger = createRunLogger(path.join(tmp, "unused"), "quiet");
    expect(fs.existsSync(logger.file)).toBe(false);
  });
});

describe("timeout plumbing", () => {
  it("passes the configured timeout down to the provider", async () => {
    const provider = fakeProvider([textResult("ok")]);
    const config = testConfig({ timeoutMs: 4321 });
    config.paths = { ...config.paths, logs: tmp, recordings: tmp };
    const instance = createLlmClient({
      config,
      provider,
      logger: createRunLogger(tmp, "run-2"),
      rateLimiter: { acquire: async () => undefined },
    });

    await instance.generateText({ step: "chat", prompt: "hi" });
    expect(provider.calls[0]!.timeoutMs).toBe(4321);
  });
});

describe("replay logging", () => {
  it("logs a missing recording as a failed call", async () => {
    const config = testConfig({ llmMode: "replay" });
    config.paths = { ...config.paths, logs: tmp, recordings: path.join(tmp, "empty") };
    const logger = createRunLogger(tmp, "run-3");
    const instance = createLlmClient({
      config,
      logger,
      rateLimiter: { acquire: async () => undefined },
    });

    await expect(instance.generateText({ step: "chat", prompt: "hi" })).rejects.toThrow();
    expect(logger.read().at(-1)).toMatchObject({
      event: "llm_call",
      mode: "replay",
      outcome: "error",
      errorType: "RecordingMissingError",
    });
  });
});

describe("prompt version", () => {
  it("appears in the run log for every call", async () => {
    const config = testConfig();
    config.paths = { ...config.paths, logs: tmp, recordings: tmp };
    const logger = createRunLogger(tmp, "run-4");
    const instance = createLlmClient({
      config,
      provider: fakeProvider([textResult("ok")]),
      logger,
      promptVersion: "abc123def456",
      rateLimiter: { acquire: async () => undefined },
    });

    await instance.generateText({ step: "chat", prompt: "hi" });
    expect(logger.read().at(-1)).toMatchObject({ promptVersion: "abc123def456" });
  });
});
