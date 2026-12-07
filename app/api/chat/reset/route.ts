import { getConfig } from "@/src/core/shared/config.ts";
import { caseIdFromPhone } from "@/src/core/partA/caseState.ts";
import { withCaseLock } from "@/src/core/partA/caseLock.ts";
import { resetCase } from "@/src/core/partA/engine.ts";
import { createQueue } from "@/src/core/partA/queue.ts";
import { normalisePhone } from "@/src/core/partA/repo.ts";
import { badRequest, failed, ok } from "../../_lib/http.ts";

/** Starts this phone's conversation again, ticket included. */
export async function POST(request: Request): Promise<Response> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return badRequest("Expected a JSON body");
  }

  const phoneRaw = (body as { phone?: unknown }).phone;
  if (typeof phoneRaw !== "string" || !phoneRaw.trim()) {
    return badRequest(`"phone" is required`);
  }

  const caseId = caseIdFromPhone(normalisePhone(phoneRaw));
  try {
    await withCaseLock(caseId, async () => {
      resetCase(caseId);
      // The draft ticket goes with it; a new conversation is a new request.
      createQueue(getConfig()).remove(caseId);
    });
    return ok({ caseId, reset: true });
  } catch (error) {
    return failed(error, "Could not reset the conversation");
  }
}
