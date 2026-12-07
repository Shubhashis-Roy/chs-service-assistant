import fs from "node:fs";
import path from "node:path";
import { getConfig, type Config } from "../shared/config.ts";
import type { Ticket } from "./ticket.ts";

/**
 * The dispatcher's work queue: a plain JSON file, one envelope per case.
 *
 * The ticket id lives on the envelope and not on the ticket, because
 * ticket_schema.json has no id field and because the id is ours to allocate -
 * never the model's. A counter in the same file keeps ids readable (CHS-0001)
 * and keeps them stable when a ticket is revised.
 */

export type DispatcherState = "pending" | "approved" | "rejected";

export interface TicketEnvelope {
  ticket_id: string;
  case_id: string;
  created_at: string;
  updated_at: string;
  dispatcher_state: DispatcherState;
  /** Set only by dispatcher.approveVisit. Nothing else may write a time. */
  confirmed_visit: string | null;
  dispatcher_name: string | null;
  /** Why the dispatcher rejected it, when they did. */
  rejected_reason: string | null;
  ticket: Ticket;
}

interface QueueFile {
  next_number: number;
  envelopes: TicketEnvelope[];
}

const EMPTY: QueueFile = { next_number: 1, envelopes: [] };

export interface Queue {
  list: () => TicketEnvelope[];
  findByTicketId: (ticketId: string) => TicketEnvelope | null;
  findByCaseId: (caseId: string) => TicketEnvelope | null;
  /** One envelope per case: a revised ticket keeps its id. */
  upsert: (caseId: string, ticket: Ticket, now: Date) => TicketEnvelope;
  replace: (envelope: TicketEnvelope) => void;
  /** Drops a case's ticket. Used when a conversation is started again. */
  remove: (caseId: string) => void;
  file: string;
}

export function formatTicketId(sequence: number): string {
  return `CHS-${String(sequence).padStart(4, "0")}`;
}

export function createQueue(config: Config = getConfig()): Queue {
  const file = path.join(config.paths.data, "queue.json");

  function read(): QueueFile {
    if (!fs.existsSync(file)) return { ...EMPTY, envelopes: [] };
    return JSON.parse(fs.readFileSync(file, "utf8")) as QueueFile;
  }

  function write(data: QueueFile): void {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`, "utf8");
  }

  return {
    file,

    list() {
      return read().envelopes;
    },

    findByTicketId(ticketId) {
      return read().envelopes.find((entry) => entry.ticket_id === ticketId) ?? null;
    },

    findByCaseId(caseId) {
      return read().envelopes.find((entry) => entry.case_id === caseId) ?? null;
    },

    upsert(caseId, ticket, now) {
      const data = read();
      const timestamp = now.toISOString();
      const index = data.envelopes.findIndex((entry) => entry.case_id === caseId);
      const existing = index >= 0 ? data.envelopes[index] : undefined;

      if (existing && index >= 0) {
        // Once a human has acted on a ticket, later chatter does not silently
        // rewrite what they approved or rejected.
        if (existing.dispatcher_state !== "pending") return existing;

        const updated: TicketEnvelope = { ...existing, ticket, updated_at: timestamp };
        data.envelopes[index] = updated;
        write(data);
        return updated;
      }

      const envelope: TicketEnvelope = {
        ticket_id: formatTicketId(data.next_number),
        case_id: caseId,
        created_at: timestamp,
        updated_at: timestamp,
        dispatcher_state: "pending",
        confirmed_visit: null,
        dispatcher_name: null,
        rejected_reason: null,
        ticket,
      };
      data.next_number += 1;
      data.envelopes.push(envelope);
      write(data);
      return envelope;
    },

    remove(caseId) {
      const data = read();
      const kept = data.envelopes.filter((entry) => entry.case_id !== caseId);
      if (kept.length === data.envelopes.length) return;
      // next_number is deliberately not rewound: a ticket id, once shown to
      // anyone, should never point at a different ticket later.
      write({ ...data, envelopes: kept });
    },

    replace(envelope) {
      const data = read();
      const index = data.envelopes.findIndex((entry) => entry.ticket_id === envelope.ticket_id);
      if (index < 0) throw new Error(`No ticket ${envelope.ticket_id} in the queue`);
      data.envelopes[index] = envelope;
      write(data);
    },
  };
}
