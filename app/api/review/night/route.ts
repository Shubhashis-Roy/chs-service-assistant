import { loadView, partBDataRoot, ReviewError } from "@/src/core/partB/review.ts";
import { badRequest, failed, ok } from "../../_lib/http.ts";

/**
 * One night's triage joined with its review decisions. Reads data/partB and
 * nothing else: no model, no key, no network, so the review page works on a
 * machine that has only ever run `npm run triage`.
 */
export async function GET(request: Request): Promise<Response> {
  const asked = new URL(request.url).searchParams.get("night");
  try {
    const view = loadView(partBDataRoot(), asked?.trim() || undefined);
    // null is not an error: it is a project where nobody has run the triage yet.
    return ok({ view });
  } catch (error) {
    if (error instanceof ReviewError) return badRequest(error.message);
    return failed(error, "Could not read the triage");
  }
}
