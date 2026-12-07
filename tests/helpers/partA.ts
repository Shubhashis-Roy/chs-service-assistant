import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Config } from "../../src/core/shared/config.ts";
import { createNullLogger, type RunLogger } from "../../src/core/shared/logger.ts";
import type { ChatResult, CallOptions, JsonSchema, LlmClient } from "../../src/core/shared/llm.ts";
import type { ChatTurn, LlmFile, ToolDeclaration } from "../../src/core/shared/provider.ts";
import { testConfig } from "./fakes.ts";

/**
 * Part A tests read the real sample_data (it is the fixture the brief gave us)
 * but write everything else into a throwaway directory.
 */
export function partAConfig(tmp: string, overrides: Partial<Config> = {}): Config {
  const config = testConfig(overrides);
  config.paths = {
    sampleData: path.join(process.cwd(), "sample_data"),
    data: tmp,
    logs: tmp,
    recordings: tmp,
  };
  return config;
}

export function makeTmpDir(prefix = "chs-parta-"): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

export interface FakeLlmScript {
  /** Called for every chatWithTools round, in order. */
  chat?: (options: CallOptions & { turns: ChatTurn[]; tools: ToolDeclaration[] }, call: number) =>
    | ChatResult
    | Promise<ChatResult>;
  /** Called for transcribe / vision / ticket / confirmation steps. */
  structured?: (options: CallOptions & { schema: JsonSchema }, call: number) => unknown;
  logger?: RunLogger;
}

export interface FakeLlm extends LlmClient {
  chatCalls: number;
  structuredCalls: number;
  structuredSteps: string[];
}

/** A hand-written stand-in: every test states exactly what the model says. */
export function fakeLlmClient(script: FakeLlmScript = {}): FakeLlm {
  const logger = script.logger ?? createNullLogger();
  const state = { chatCalls: 0, structuredCalls: 0, structuredSteps: [] as string[] };

  const client: FakeLlm = {
    logger,
    get chatCalls() {
      return state.chatCalls;
    },
    get structuredCalls() {
      return state.structuredCalls;
    },
    get structuredSteps() {
      return state.structuredSteps;
    },

    async chatWithTools(options) {
      const index = state.chatCalls;
      state.chatCalls += 1;
      if (!script.chat) return { text: "ok", toolCalls: [] };
      return script.chat(options, index);
    },

    async generateStructured<T>(options: CallOptions & { schema: JsonSchema }): Promise<T> {
      const index = state.structuredCalls;
      state.structuredCalls += 1;
      state.structuredSteps.push(options.step);
      if (!script.structured) throw new Error(`No structured response scripted for ${options.step}`);
      return script.structured(options, index) as T;
    },

    async generateText() {
      return "ok";
    },

    async transcribeAudio() {
      throw new Error("transcribeAudio is not used by Part A");
    },

    async analyzeImage<T>(_file: LlmFile, schema: JsonSchema, prompt: string): Promise<T> {
      return client.generateStructured<T>({ step: "vision", prompt, schema });
    },
  };

  return client;
}

/** The ticket draft the model is expected to return, with sensible defaults. */
export function ticketDraft(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    issue_summary_en: "Cooling unit is not cooling. Reported by the customer.",
    symptoms: ["not cooling"],
    error_codes: [],
    urgency_suggested: "P3",
    urgency_reason: "Reduced performance reported.",
    attachment_descriptions_en: [],
    missing_info: [],
    notes_for_dispatcher: "",
    ...overrides,
  };
}
