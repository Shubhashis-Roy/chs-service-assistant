import { getConfig } from "@/src/core/shared/config.ts";
import { createConversations } from "@/src/core/partA/conversations.ts";
import { normalisePhone } from "@/src/core/partA/repo.ts";
import { badRequest, failed, ok } from "../../_lib/http.ts";

/**
 * Moves this phone number to a brand new conversation.
 *
 * Nothing is deleted. The previous case file, its outbox entries and its
 * ticket all stay exactly where they are - the dispatcher may be working on
 * that ticket right now - and the chat page simply starts asking about the
 * new case id instead.
 */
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

  try {
    const caseId = createConversations(getConfig()).start(normalisePhone(phoneRaw));
    return ok({ caseId, reset: true });
  } catch (error) {
    return failed(error, "Could not start a new conversation");
  }
}
