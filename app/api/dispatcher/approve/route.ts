import { approveVisit, DispatcherError } from "@/src/core/partA/dispatcher.ts";
import { badRequest, failed, ok } from "../../_lib/http.ts";

/**
 * The only route in the application that can put a visit time in front of a
 * customer. It does nothing itself: approveVisit holds the rules (ticket must
 * be reviewable, an unverified customer needs a call-back first, the
 * translation must keep the reference and the digits).
 */
export async function POST(request: Request): Promise<Response> {
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return badRequest("Expected a JSON body");
  }

  const text = (field: string): string => {
    const value = body[field];
    if (typeof value !== "string" || !value.trim()) throw new Error(`"${field}" is required`);
    return value.trim();
  };

  let input;
  let ticketId: string;
  try {
    ticketId = text("ticketId");
    input = {
      date: text("date"),
      windowFrom: text("windowFrom"),
      windowTo: text("windowTo"),
      dispatcherName: text("dispatcherName"),
      calledBackToVerify: body.calledBackToVerify === true,
    };
  } catch (error) {
    return badRequest(error instanceof Error ? error.message : "Invalid approval");
  }

  try {
    const result = await approveVisit(ticketId, input);
    return ok({
      envelope: result.envelope,
      sent: result.message,
      english: result.english,
      language: result.language,
      usedEnglishFallback: result.usedEnglishFallback,
    });
  } catch (error) {
    // A refusal is the system working, so it reads as a plain 400, not a crash.
    if (error instanceof DispatcherError) return badRequest(error.message);
    return failed(error, "Could not confirm the visit");
  }
}
