import type { CaseState } from "./caseState.ts";
import type { OutboundMessage } from "./outbox.ts";

/**
 * One conversation, in order, from the two halves we store separately: what
 * the customer sent (the case's inbox) and what we sent (the outbox).
 *
 * It lives in core rather than in the page because the dispatcher label is a
 * rule, not decoration: a message marked "dispatcher" is one that a human
 * approved, and that distinction is the whole point of the approval step.
 */

export type TranscriptRole = "customer" | "assistant" | "dispatcher";

export interface TranscriptMessage {
  ts: string;
  role: TranscriptRole;
  text: string;
  language: string | null;
  /** Which fixed message was used, when the text was not generated. */
  fallback: string | null;
  attachment: { kind: "voice" | "image"; path: string } | null;
}

/** Customer first when timestamps tie: we answer after we are asked. */
function order(message: TranscriptMessage): string {
  return `${message.ts}#${message.role === "customer" ? 0 : 1}`;
}

export function buildTranscript(
  state: CaseState | null,
  outbound: OutboundMessage[],
): TranscriptMessage[] {
  const messages: TranscriptMessage[] = [];

  for (const received of state?.inbox ?? []) {
    messages.push({
      ts: received.ts,
      role: "customer",
      text: received.text,
      language: null,
      fallback: null,
      attachment:
        received.file && received.kind !== "text"
          ? { kind: received.kind, path: received.file }
          : null,
    });
  }

  for (const sent of outbound) {
    messages.push({
      ts: sent.ts,
      role: sent.source,
      text: sent.text,
      language: sent.language,
      fallback: sent.fallback,
      attachment: null,
    });
  }

  return messages.sort((left, right) => order(left).localeCompare(order(right)));
}
