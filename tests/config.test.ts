import { describe, expect, it } from "vitest";
import { ConfigError, __testing } from "../src/core/shared/config.ts";

const { buildConfig } = __testing;

describe("config", () => {
  it("falls back to the default model and resolves paths against the root", () => {
    const config = buildConfig({ GEMINI_API_KEY: "test-key" }, "/repo");

    expect(config.llmMode).toBe("live");
    expect(config.geminiModel).toBe("gemini-3.5-flash-lite");
    expect(config.geminiFallbackModel).toBe("");
    expect(config.paths.sampleData).toBe("/repo/sample_data");
  });

  it("requires an API key unless the mode is replay", () => {
    expect(() => buildConfig({}, "/repo")).toThrow(ConfigError);
    expect(buildConfig({ LLM_MODE: "replay" }, "/repo").llmMode).toBe("replay");
  });

  it("rejects an unknown LLM_MODE", () => {
    expect(() => buildConfig({ GEMINI_API_KEY: "k", LLM_MODE: "offline" }, "/repo")).toThrow(
      /LLM_MODE must be one of/,
    );
  });
});

describe("per-step models", () => {
  it("defaults every step to GEMINI_MODEL", () => {
    const config = buildConfig({ GEMINI_API_KEY: "k", GEMINI_MODEL: "main" }, "/repo");
    expect(Object.values(config.models)).toEqual(["main", "main", "main", "main", "main"]);
  });

  it("lets a single step be pointed at a stronger model", () => {
    const config = buildConfig(
      { GEMINI_API_KEY: "k", GEMINI_MODEL: "lite", MODEL_TICKET: "stronger" },
      "/repo",
    );
    expect(config.models.ticket).toBe("stronger");
    expect(config.models.chat).toBe("lite");
  });

  it("reads the reliability settings and rejects nonsense", () => {
    const config = buildConfig(
      { GEMINI_API_KEY: "k", LLM_TIMEOUT_MS: "5000", LLM_MAX_RETRIES: "2", LLM_MAX_RPM: "10" },
      "/repo",
    );
    expect(config).toMatchObject({ timeoutMs: 5000, maxRetries: 2, maxRequestsPerMinute: 10 });

    expect(() => buildConfig({ GEMINI_API_KEY: "k", LLM_TIMEOUT_MS: "-1" }, "/repo")).toThrow(
      /must be a positive number/,
    );
  });

  it("does not require an API key in replay mode", () => {
    expect(() => buildConfig({ LLM_MODE: "replay" }, "/repo")).not.toThrow();
  });
});
