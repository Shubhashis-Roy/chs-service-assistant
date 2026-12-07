import { getConfig } from "@/src/core/shared/config.ts";
import { createQueue } from "@/src/core/partA/queue.ts";
import { badRequest, failed, notFound, ok } from "../../_lib/http.ts";

export async function GET(request: Request): Promise<Response> {
  const id = new URL(request.url).searchParams.get("id");
  if (!id?.trim()) return badRequest(`"id" is required`);

  try {
    const envelope = createQueue(getConfig()).findByTicketId(id.trim());
    if (!envelope) return notFound(`No ticket ${id}`);
    return ok({ envelope });
  } catch (error) {
    return failed(error, "Could not read the ticket");
  }
}
