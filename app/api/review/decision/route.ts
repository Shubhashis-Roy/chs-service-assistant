import {
  partBDataRoot,
  recordDecision,
  ReviewError,
  type ReviewAction,
} from "@/src/core/partB/review.ts";
import { badRequest, failed, ok } from "../../_lib/http.ts";

const ACTIONS: ReviewAction[] = ["approve", "edit", "reject"];

function isAction(value: unknown): value is ReviewAction {
  return typeof value === "string" && (ACTIONS as string[]).includes(value);
}

/**
 * Approve, edit or reject one draft. Every rule - a rejection needs a reason,
 * an edit keeps the original, the history only grows - is in review.ts; this
 * route checks the shape of the request and hands over.
 *
 * There is no route in this application that sends a work order anywhere.
 */
export async function POST(request: Request): Promise<Response> {
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return badRequest("Expected a JSON body");
  }

  const night = typeof body.night === "string" ? body.night.trim() : "";
  const groupId = typeof body.groupId === "string" ? body.groupId.trim() : "";
  if (night === "" || groupId === "") return badRequest("A night and a job are both required.");
  if (!isAction(body.action)) return badRequest(`Action must be one of ${ACTIONS.join(", ")}.`);

  try {
    const result = recordDecision(partBDataRoot(), night, {
      groupId,
      action: body.action,
      reviewer: typeof body.reviewer === "string" ? body.reviewer : "",
      reason: typeof body.reason === "string" ? body.reason : undefined,
      text: typeof body.text === "string" ? body.text : undefined,
    });
    return ok({ view: result.view, decision: result.decision });
  } catch (error) {
    // A refusal is the review step working, so it reads as a plain 400.
    if (error instanceof ReviewError) return badRequest(error.message);
    return failed(error, "Could not record the decision");
  }
}
