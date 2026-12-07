import { getConfig } from "@/src/core/shared/config.ts";
import { createCaseStore } from "@/src/core/partA/caseState.ts";
import { createConversations } from "@/src/core/partA/conversations.ts";
import { caseLogFile } from "@/src/core/partA/llmFactory.ts";
import { createOutbox } from "@/src/core/partA/outbox.ts";
import { createQueue } from "@/src/core/partA/queue.ts";
import { normalisePhone } from "@/src/core/partA/repo.ts";
import { buildTranscript } from "@/src/core/partA/transcript.ts";
import { badRequest, failed, ok } from "../../_lib/http.ts";

/**
 * Everything the chat page shows: the conversation, and the internal view a
 * reviewer opens beside it. The ticket is in the response because the page
 * keeps it behind a panel marked "not visible to the customer".
 */
export async function GET(request: Request): Promise<Response> {
  const phoneRaw = new URL(request.url).searchParams.get("phone");
  if (!phoneRaw?.trim()) return badRequest(`"phone" is required`);

  try {
    const config = getConfig();
    const phone = normalisePhone(phoneRaw);
    const caseId = createConversations(config).current(phone);

    const state = createCaseStore(config).load(caseId);
    const outbound = createOutbox(config).forCase(caseId);
    const envelope = createQueue(config).findByCaseId(caseId);

    return ok({
      phone,
      caseId,
      exists: state !== null,
      verified: state?.verified ?? null,
      replyLanguage: state?.replyLanguage ?? null,
      turnCount: state?.turnCount ?? 0,
      messages: buildTranscript(state, outbound),
      ticketId: envelope?.ticket_id ?? null,
      ticketStatus: envelope?.ticket.status ?? null,
      dispatcherState: envelope?.dispatcher_state ?? null,
      confirmedVisit: envelope?.confirmed_visit ?? null,
      ticket: envelope?.ticket ?? null,
      logFile: caseLogFile(caseId),
    });
  } catch (error) {
    return failed(error, "Could not read the conversation");
  }
}
