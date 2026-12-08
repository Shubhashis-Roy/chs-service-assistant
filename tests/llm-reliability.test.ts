import { describe, expect, it, vi } from "vitest";
import { createLlmClient } from "../src/core/shared/llm.ts";
import {
  LLMInvalidOutputError,
  LLMQuotaError,
  LLMUnavailableError,
} from "../src/core/shared/errors.ts";
import { createNullLogger } from "../src/core/shared/logger.ts";
import { apiError, fakeProvider, testConfig, textResult } from "./helpers/fakes.ts";

// Sleeping is faked everywhere so retries and backoff cost no wall-clock time.
function client(provider: ReturnType<typeof fakeProvider>, config = testConfig()) {
  const sleep = vi.fn(async () => undefined);
  const instance = createLlmClient({
    config,
    provider,
    logger: createNullLogger(),
    rateLimiter: { acquire: async () => undefined },
    sleep,
  });
  return { instance, sleep };
}

const SCHEMA = {
  type: "object",
  properties: { answer: { type: "string" } },
  required: ["answer"],
  additionalProperties: false,
};

describe("retries", () => {
  it("retries a per-minute 429 and succeeds", async () => {
    const provider = fakeProvider([
      apiError(429, "Resource exhausted. Quota metric: generate requests per minute"),
      textResult("hello"),
    ]);
    const { instance, sleep } = client(provider);

    await expect(instance.generateText({ step: "chat", prompt: "hi" })).resolves.toBe("hello");
    expect(provider.calls).toHaveLength(2);
    expect(sleep).toHaveBeenCalledOnce();
  });

  it("retries a 5xx", async () => {
    const provider = fakeProvider([apiError(503, "service unavailable"), textResult("ok")]);
    const { instance } = client(provider);

    await expect(instance.generateText({ step: "chat", prompt: "hi" })).resolves.toBe("ok");
    expect(provider.calls).toHaveLength(2);
  });

  it("retries a network failure", async () => {
    const provider = fakeProvider([new TypeError("fetch failed"), textResult("ok")]);
    const { instance } = client(provider);

    await expect(instance.generateText({ step: "chat", prompt: "hi" })).resolves.toBe("ok");
    expect(provider.calls).toHaveLength(2);
  });

  it("does NOT retry a daily-quota 429", async () => {
    const provider = fakeProvider([
      apiError(429, 'Quota exceeded for metric: GenerateRequestsPerDayPerProject'),
    ]);
    const { instance, sleep } = client(provider);

    await expect(instance.generateText({ step: "chat", prompt: "hi" })).rejects.toBeInstanceOf(
      LLMQuotaError,
    );
    expect(provider.calls).toHaveLength(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it("gives up after maxRetries and reports it as unavailable", async () => {
    const provider = fakeProvider([apiError(503, "service unavailable")]);
    const { instance } = client(provider, testConfig({ maxRetries: 2 }));

    await expect(instance.generateText({ step: "chat", prompt: "hi" })).rejects.toBeInstanceOf(
      LLMUnavailableError,
    );
    expect(provider.calls).toHaveLength(3); // first attempt + 2 retries
  });

  it("honours a retry-after hint from the provider", async () => {
    const provider = fakeProvider([
      apiError(429, 'rate limited {"retryDelay":"7s"}'),
      textResult("ok"),
    ]);
    const { instance, sleep } = client(provider);

    await instance.generateText({ step: "chat", prompt: "hi" });
    expect(sleep).toHaveBeenCalledWith(7000);
  });

  it("treats a timeout as unavailable and retries it", async () => {
    const provider = fakeProvider([new Error("LLM call timed out after 1000ms"), textResult("ok")]);
    const { instance } = client(provider);

    await expect(instance.generateText({ step: "chat", prompt: "hi" })).resolves.toBe("ok");
    expect(provider.calls).toHaveLength(2);
  });
});

describe("structured output", () => {
  it("returns parsed JSON when it matches the schema", async () => {
    const provider = fakeProvider([textResult('{"answer":"42"}')]);
    const { instance } = client(provider);

    await expect(
      instance.generateStructured({ step: "ticket", prompt: "q", schema: SCHEMA }),
    ).resolves.toEqual({ answer: "42" });
  });

  it("retries once with the validation error, then succeeds", async () => {
    const provider = fakeProvider([textResult('{"answer":7}'), textResult('{"answer":"7"}')]);
    const { instance } = client(provider);

    await expect(
      instance.generateStructured({ step: "ticket", prompt: "q", schema: SCHEMA }),
    ).resolves.toEqual({ answer: "7" });

    // The correction turn must tell the model what was actually wrong.
    const second = provider.calls[1]!;
    const lastTurn = second.turns.at(-1)!;
    expect(lastTurn.role).toBe("user");
    expect(JSON.stringify(lastTurn)).toContain("must be string");
  });

  it("throws LLMInvalidOutputError when the retry is also invalid", async () => {
    const provider = fakeProvider([textResult("not json at all")]);
    const { instance } = client(provider);

    await expect(
      instance.generateStructured({ step: "ticket", prompt: "q", schema: SCHEMA }),
    ).rejects.toBeInstanceOf(LLMInvalidOutputError);
    expect(provider.calls).toHaveLength(2);
  });

  it("never returns unvalidated JSON", async () => {
    const provider = fakeProvider([textResult('{"wrong":"shape"}')]);
    const { instance } = client(provider);

    await expect(
      instance.generateStructured({ step: "ticket", prompt: "q", schema: SCHEMA }),
    ).rejects.toBeInstanceOf(LLMInvalidOutputError);
  });
});

describe("fallback model", () => {
  it("tries the fallback once when the step model is unavailable", async () => {
    const provider = fakeProvider([
      apiError(503, "down"),
      apiError(503, "down"),
      apiError(503, "down"),
      apiError(503, "down"),
      textResult("from fallback"),
    ]);
    const { instance } = client(
      provider,
      testConfig({ geminiFallbackModel: "stronger-model", maxRetries: 3 }),
    );

    await expect(instance.generateText({ step: "chat", prompt: "hi" })).resolves.toBe(
      "from fallback",
    );
    expect(provider.calls.at(-1)!.model).toBe("stronger-model");
  });

  it("gives the fallback one request, not another retry loop", async () => {
    // The fallback is usually the scarcer model. A busy one stays busy for
    // longer than a backoff, and six tries at it is six of a daily quota.
    const provider = fakeProvider([apiError(503, "high demand")]);
    const { instance } = client(
      provider,
      testConfig({ geminiFallbackModel: "stronger-model", maxRetries: 2 }),
    );

    await expect(instance.generateText({ step: "chat", prompt: "hi" })).rejects.toBeInstanceOf(
      LLMUnavailableError,
    );
    // 3 on the step's model (first attempt + 2 retries), then exactly 1 more.
    expect(provider.calls).toHaveLength(4);
    expect(provider.calls.filter((call) => call.model === "stronger-model")).toHaveLength(1);
  });

  it("does not fall back on a malformed-request error", async () => {
    const provider = fakeProvider([apiError(400, "invalid argument")]);
    const { instance } = client(provider, testConfig({ geminiFallbackModel: "stronger-model" }));

    await expect(instance.generateText({ step: "chat", prompt: "hi" })).rejects.toThrow(
      /invalid argument/,
    );
    expect(provider.calls).toHaveLength(1);
  });
});

describe("per-step model selection", () => {
  it("uses the model configured for the step", async () => {
    const provider = fakeProvider([textResult("ok")]);
    const config = testConfig();
    config.models.vision = "vision-model";
    const { instance } = client(provider, config);

    await instance.generateText({ step: "vision", prompt: "hi" });
    expect(provider.calls[0]!.model).toBe("vision-model");
  });
});

describe("tool calls", () => {
  it("passes declarations through and returns the calls without executing them", async () => {
    const provider = fakeProvider([
      { text: null, toolCalls: [{ name: "lookup_customer", args: { phone: "+971500000101" } }] },
    ]);
    const { instance } = client(provider);

    const result = await instance.chatWithTools({
      step: "chat",
      turns: [{ role: "user", text: "hi" }],
      tools: [
        {
          name: "lookup_customer",
          description: "Find a customer by phone number",
          parameters: { type: "object", properties: { phone: { type: "string" } } },
        },
      ],
    });

    expect(result.toolCalls).toEqual([
      { name: "lookup_customer", args: { phone: "+971500000101" } },
    ]);
    expect(provider.calls[0]!.tools).toHaveLength(1);
  });
});
