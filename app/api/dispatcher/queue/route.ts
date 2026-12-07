import { listQueue, sortQueueForDispatcher } from "@/src/core/partA/dispatcher.ts";
import { buildCustomerPanel, type CustomerPanel } from "@/src/core/partA/dispatcherView.ts";
import { failed, ok } from "../../_lib/http.ts";

export async function GET(): Promise<Response> {
  try {
    const envelopes = sortQueueForDispatcher(listQueue());

    // Looked up here rather than stored on the ticket: the register is the
    // source of truth, and a dispatcher should see it as it is now.
    const panels: Record<string, CustomerPanel> = {};
    for (const envelope of envelopes) {
      panels[envelope.ticket_id] = buildCustomerPanel(envelope);
    }

    return ok({ envelopes, panels });
  } catch (error) {
    return failed(error, "Could not read the queue");
  }
}
