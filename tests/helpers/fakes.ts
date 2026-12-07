import type { Config } from "../../src/core/shared/config.ts";
import type { LlmProvider, ProviderRequest, ProviderResult } from "../../src/core/shared/provider.ts";

export function testConfig(overrides: Partial<Config> = {}): Config {
  return {
    llmMode: "live",
    geminiApiKey: "test-key",
    geminiModel: "test-model",
    geminiFallbackModel: "",
    models: {
      transcribe: "test-model",
      vision: "test-model",
      chat: "test-model",
      ticket: "test-model",
      triage: "test-model",
    },
    timeoutMs: 1000,
    maxRetries: 3,
    maxRequestsPerMinute: 14,
    nowOverride: "",
    paths: { sampleData: "/tmp", data: "/tmp", logs: "/tmp", recordings: "/tmp" },
    ...overrides,
  };
}

/** An HTTP-shaped error, the way the SDK surfaces one. */
export function apiError(status: number, message: string): Error {
  return Object.assign(new Error(message), { status });
}

export interface FakeProvider extends LlmProvider {
  calls: ProviderRequest[];
}

/** Returns each scripted outcome in turn; an Error is thrown instead of returned. */
export function fakeProvider(outcomes: (ProviderResult | Error)[]): FakeProvider {
  const calls: ProviderRequest[] = [];
  let index = 0;

  return {
    name: "fake",
    calls,
    async generate(request) {
      calls.push(structuredClone(request));
      const outcome = outcomes[Math.min(index, outcomes.length - 1)];
      index += 1;
      if (outcome instanceof Error) throw outcome;
      if (!outcome) throw new Error("fake provider ran out of outcomes");
      return outcome;
    },
  };
}

export function textResult(text: string): ProviderResult {
  return { text, toolCalls: [] };
}
