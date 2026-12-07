import type { LlmStep } from "./config.ts";

/**
 * The shape the rest of the app speaks. Nothing outside gemini.ts knows which
 * provider is behind it, which is what makes the provider swappable and lets
 * record/replay store responses that are not tied to one SDK's object graph.
 */

export interface LlmFile {
  /** Raw bytes. Never written to a recording or a log. */
  bytes: Uint8Array;
  mimeType: string;
  /** For logs and error messages only. */
  name: string;
}

export interface JsonSchema {
  [key: string]: unknown;
}

export interface ToolDeclaration {
  name: string;
  description: string;
  /** JSON Schema for the arguments. */
  parameters: JsonSchema;
}

export interface ToolCall {
  name: string;
  args: Record<string, unknown>;
  /**
   * Opaque base64 token Gemini attaches to a function call while thinking.
   * It must be handed back unchanged on the next request or the API rejects
   * the whole conversation with "missing a thought_signature". We only ever
   * carry it; we never read, build or alter one.
   */
  thoughtSignature?: string;
}

export interface ToolResult {
  name: string;
  result: unknown;
}

export type ChatTurn =
  | { role: "user"; text?: string; files?: LlmFile[] }
  | { role: "model"; text?: string; textThoughtSignature?: string; toolCalls?: ToolCall[] }
  | { role: "tool"; results: ToolResult[] };

export interface ProviderRequest {
  step: LlmStep;
  model: string;
  /** Identifies the prompt set used. Part of the recording key and the log. */
  promptVersion?: string;
  system?: string;
  turns: ChatTurn[];
  /** When set, the provider must return JSON matching this schema. */
  responseSchema?: JsonSchema;
  tools?: ToolDeclaration[];
  timeoutMs: number;
}

export interface TokenUsage {
  prompt?: number;
  output?: number;
  total?: number;
}

export interface ProviderResult {
  text: string | null;
  toolCalls: ToolCall[];
  /** Signature that came back on the text part, if there was one. */
  textThoughtSignature?: string;
  usage?: TokenUsage;
}

export interface LlmProvider {
  name: string;
  generate: (request: ProviderRequest) => Promise<ProviderResult>;
}
