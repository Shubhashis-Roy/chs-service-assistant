import "dotenv/config";
import { getConfig } from "../src/core/shared/config.ts";
import { getLlmClient } from "../src/core/shared/llm.ts";

// Smoke test for the API key and model: one tiny call, nothing else.
async function main(): Promise<void> {
  const { models, geminiFallbackModel, llmMode } = getConfig();
  console.log(
    `LLM_MODE=${llmMode}  chat model=${models.chat}  fallback=${geminiFallbackModel || "(none)"}`,
  );

  const reply = await getLlmClient().generateText({ step: "chat", prompt: "Reply with OK" });
  console.log(`Reply: ${reply.trim()}`);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? `${error.name}: ${error.message}` : error);
  process.exitCode = 1;
});
