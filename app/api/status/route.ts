import { getConfig } from "@/src/core/shared/config.ts";
import { createClock, deskStatus, formatDubai } from "@/src/core/partA/hours.ts";
import { failed, ok } from "../_lib/http.ts";

/** The banner on the home page: which mode we are in, and what "now" means. */
export async function GET(): Promise<Response> {
  try {
    const config = getConfig();
    const now = createClock(config.nowOverride).now();
    return ok({
      llmMode: config.llmMode,
      model: config.geminiModel,
      simulatedNow: config.nowOverride ? formatDubai(now) : null,
      now: formatDubai(now),
      deskStatus: deskStatus(now),
    });
  } catch (error) {
    return failed(error, "Could not read the configuration");
  }
}
