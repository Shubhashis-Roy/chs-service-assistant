import { DispatcherError, rejectTicket } from "@/src/core/partA/dispatcher.ts";
import { badRequest, failed, ok } from "../../_lib/http.ts";

export async function POST(request: Request): Promise<Response> {
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return badRequest("Expected a JSON body");
  }

  const ticketId = body.ticketId;
  const reason = body.reason;
  if (typeof ticketId !== "string" || !ticketId.trim()) return badRequest(`"ticketId" is required`);
  if (typeof reason !== "string" || !reason.trim()) {
    return badRequest("A reason is required to reject a ticket");
  }

  try {
    return ok({ envelope: rejectTicket(ticketId.trim(), reason.trim()) });
  } catch (error) {
    if (error instanceof DispatcherError) return badRequest(error.message);
    return failed(error, "Could not reject the ticket");
  }
}
