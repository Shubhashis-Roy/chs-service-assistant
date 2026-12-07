import { listQueue, sortQueueForDispatcher } from "@/src/core/partA/dispatcher.ts";
import { failed, ok } from "../../_lib/http.ts";

export async function GET(): Promise<Response> {
  try {
    return ok({ envelopes: sortQueueForDispatcher(listQueue()) });
  } catch (error) {
    return failed(error, "Could not read the queue");
  }
}
