import { GoogleGenAI } from "@google/genai";
import type { Content, FunctionDeclaration, Part } from "@google/genai";
import type { ChatTurn, LlmProvider, ProviderRequest, ProviderResult } from "./provider.ts";

/**
 * The only file that imports the Gemini SDK. It uses ai.models.generateContent
 * (the stateless Contents API) rather than ai.interactions, because we keep the
 * conversation ourselves: a request that fully describes itself is what makes
 * record/replay and the run log possible.
 */

function toParts(turn: Extract<ChatTurn, { role: "user" }>): Part[] {
  const parts: Part[] = [];
  if (turn.text) parts.push({ text: turn.text });
  for (const file of turn.files ?? []) {
    parts.push({
      inlineData: {
        mimeType: file.mimeType,
        data: Buffer.from(file.bytes).toString("base64"),
      },
    });
  }
  return parts;
}

function toContents(turns: ChatTurn[]): Content[] {
  return turns.map((turn): Content => {
    switch (turn.role) {
      case "user":
        return { role: "user", parts: toParts(turn) };
      case "model": {
        const parts: Part[] = [];
        if (turn.text) parts.push({ text: turn.text });
        for (const call of turn.toolCalls ?? []) {
          parts.push({ functionCall: { name: call.name, args: call.args } });
        }
        return { role: "model", parts };
      }
      case "tool":
        // Tool output is sent back under the user role, one part per result.
        return {
          role: "user",
          parts: turn.results.map((result) => ({
            functionResponse: {
              name: result.name,
              response: { result: result.result } as Record<string, unknown>,
            },
          })),
        };
    }
  });
}

function toFunctionDeclarations(request: ProviderRequest): FunctionDeclaration[] | undefined {
  if (!request.tools?.length) return undefined;
  return request.tools.map((tool) => ({
    name: tool.name,
    description: tool.description,
    parametersJsonSchema: tool.parameters,
  }));
}

export function createGeminiProvider(apiKey: string): LlmProvider {
  const ai = new GoogleGenAI({ apiKey });

  return {
    name: "gemini",

    async generate(request: ProviderRequest): Promise<ProviderResult> {
      const controller = new AbortController();
      const timer = setTimeout(() => {
        controller.abort(new Error(`LLM call timed out after ${request.timeoutMs}ms`));
      }, request.timeoutMs);

      try {
        const declarations = toFunctionDeclarations(request);
        const response = await ai.models.generateContent({
          model: request.model,
          contents: toContents(request.turns),
          config: {
            abortSignal: controller.signal,
            httpOptions: { timeout: request.timeoutMs },
            ...(request.system ? { systemInstruction: request.system } : {}),
            ...(request.responseSchema
              ? {
                  responseMimeType: "application/json",
                  responseJsonSchema: request.responseSchema,
                }
              : {}),
            ...(declarations
              ? {
                  tools: [{ functionDeclarations: declarations }],
                  // We execute tools ourselves; the model only ever asks.
                  automaticFunctionCalling: { disable: true },
                }
              : {}),
          },
        });

        return {
          text: response.text ?? null,
          toolCalls: (response.functionCalls ?? [])
            .filter((call) => Boolean(call.name))
            .map((call) => ({ name: call.name!, args: call.args ?? {} })),
          usage: response.usageMetadata
            ? {
                prompt: response.usageMetadata.promptTokenCount,
                output: response.usageMetadata.candidatesTokenCount,
                total: response.usageMetadata.totalTokenCount,
              }
            : undefined,
        };
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
