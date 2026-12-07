"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";

/**
 * The human approval step. Nothing here decides anything: approve and reject
 * post to routes that call dispatcher.ts, and a refusal ("call the customer
 * back first") comes back from core as a plain sentence we show as-is.
 */

interface TicketAttachment {
  type: "voice" | "image";
  file: string;
  description_en: string;
  transcript_original: string | null;
  transcript_en: string | null;
}

interface Ticket {
  customer_id: string | null;
  customer_verified: boolean;
  contact_name: string | null;
  contact_phone: string;
  site_id: string | null;
  machine_serial: string | null;
  machine_match: string;
  machine_type: string | null;
  issue_summary_en: string;
  symptoms: string[];
  error_codes: string[];
  urgency_suggested: string;
  urgency_reason: string;
  safety_concern: boolean;
  customer_language: string;
  customer_requested_time: string | null;
  contract_level_on_record: string | null;
  attachments: TicketAttachment[];
  original_messages: string[];
  missing_info: string[];
  duplicate_of: string | null;
  status: string;
  notes_for_dispatcher: string;
}

interface Envelope {
  ticket_id: string;
  case_id: string;
  created_at: string;
  updated_at: string;
  dispatcher_state: "pending" | "approved" | "rejected";
  confirmed_visit: string | null;
  dispatcher_name: string | null;
  rejected_reason: string | null;
  ticket: Ticket;
}

interface ApprovalResponse {
  error?: string;
  envelope?: Envelope;
  sent?: string;
  english?: string;
  language?: string;
  usedEnglishFallback?: boolean;
}

const STATUS_STYLE: Record<string, string> = {
  pending_dispatcher_review: "bg-blue-100 text-blue-900",
  needs_info: "bg-amber-100 text-amber-900",
  escalated_to_human_now: "bg-red-100 text-red-900",
};

export default function DispatcherPage() {
  const [envelopes, setEnvelopes] = useState<Envelope[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [raw, setRaw] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ApprovalResponse | null>(null);
  const [working, setWorking] = useState(false);

  const [date, setDate] = useState("");
  const [windowFrom, setWindowFrom] = useState("10:00");
  const [windowTo, setWindowTo] = useState("12:00");
  const [dispatcherName, setDispatcherName] = useState("");
  const [calledBack, setCalledBack] = useState(false);
  const [rejectReason, setRejectReason] = useState("");

  // Written as a promise chain, not async/await: the state updates then happen
  // in callbacks, which is what the React lint rule wants from an effect.
  const load = useCallback(
    (): Promise<void> =>
      fetch("/api/dispatcher/queue")
        .then((response) => response.json() as Promise<{ envelopes?: Envelope[]; error?: string }>)
        .then((data) => {
          if (data.error) setError(data.error);
          else setEnvelopes(data.envelopes ?? []);
        })
        .catch(() => setError("Could not read the queue. Is the server still running?")),
    [],
  );

  useEffect(() => {
    void load();
  }, [load]);

  const selected = envelopes.find((entry) => entry.ticket_id === selectedId) ?? null;
  const ticket = selected?.ticket ?? null;
  const blockedReason =
    ticket?.status === "needs_info"
      ? `This ticket is still missing information (${ticket.missing_info.join(", ") || "unknown"}). Complete it before confirming a visit.`
      : selected && selected.dispatcher_state !== "pending"
        ? `This ticket has already been ${selected.dispatcher_state}.`
        : null;

  async function approve(): Promise<void> {
    if (!selected) return;
    setWorking(true);
    setError(null);
    setResult(null);
    try {
      const response = await fetch("/api/dispatcher/approve", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          ticketId: selected.ticket_id,
          date,
          windowFrom,
          windowTo,
          dispatcherName,
          calledBackToVerify: calledBack,
        }),
      });
      const data = (await response.json()) as ApprovalResponse;
      if (data.error) setError(data.error);
      else setResult(data);
    } catch {
      setError("Could not confirm the visit.");
    } finally {
      setWorking(false);
      await load();
    }
  }

  async function reject(): Promise<void> {
    if (!selected) return;
    setWorking(true);
    setError(null);
    setResult(null);
    try {
      const response = await fetch("/api/dispatcher/reject", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ticketId: selected.ticket_id, reason: rejectReason }),
      });
      const data = (await response.json()) as { error?: string };
      if (data.error) setError(data.error);
      else setRejectReason("");
    } catch {
      setError("Could not reject the ticket.");
    } finally {
      setWorking(false);
      await load();
    }
  }

  return (
    <main className="mx-auto max-w-6xl space-y-4 p-4 sm:p-6">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold">Dispatcher</h1>
          <p className="text-sm text-neutral-600">
            Worst first: escalated, then P1 to P4, then oldest. Only this page can confirm a visit
            time with a customer.
          </p>
        </div>
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => void load()}
            className="rounded border border-neutral-300 px-3 py-1 text-sm hover:bg-neutral-100"
          >
            Refresh
          </button>
          <Link href="/" className="text-sm text-blue-700 underline">
            Home
          </Link>
        </div>
      </header>

      {error && (
        <p className="rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-900">
          {error}
        </p>
      )}

      <section className="overflow-x-auto rounded-lg border border-neutral-300 bg-white">
        <table className="w-full text-left text-sm">
          <thead className="bg-neutral-100 text-xs tracking-wide text-neutral-600 uppercase">
            <tr>
              <th className="px-3 py-2">Ticket</th>
              <th className="px-3 py-2">Created</th>
              <th className="px-3 py-2">Customer</th>
              <th className="px-3 py-2">Machine</th>
              <th className="px-3 py-2">Urgency</th>
              <th className="px-3 py-2">Status</th>
              <th className="px-3 py-2">Safety</th>
              <th className="px-3 py-2">Duplicate</th>
            </tr>
          </thead>
          <tbody>
            {envelopes.length === 0 && (
              <tr>
                <td colSpan={8} className="px-3 py-6 text-center text-neutral-500">
                  The queue is empty. Start a conversation on the chat page.
                </td>
              </tr>
            )}
            {envelopes.map((envelope) => {
              const highlight =
                envelope.ticket.status === "escalated_to_human_now" || envelope.ticket.safety_concern;
              return (
                <tr
                  key={envelope.ticket_id}
                  onClick={() => {
                    setSelectedId(envelope.ticket_id);
                    setResult(null);
                    setError(null);
                  }}
                  className={`cursor-pointer border-t border-neutral-200 hover:bg-neutral-50 ${
                    highlight ? "bg-red-50" : ""
                  } ${selectedId === envelope.ticket_id ? "ring-2 ring-blue-400 ring-inset" : ""}`}
                >
                  <td className="px-3 py-2 font-medium">{envelope.ticket_id}</td>
                  <td className="px-3 py-2 text-neutral-600">
                    {envelope.created_at.replace("T", " ").slice(0, 16)}
                  </td>
                  <td className="px-3 py-2">
                    {envelope.ticket.customer_verified ? (
                      (envelope.ticket.customer_id ?? envelope.ticket.contact_phone)
                    ) : (
                      <span className="font-semibold text-amber-800">UNVERIFIED</span>
                    )}
                  </td>
                  <td className="px-3 py-2">{envelope.ticket.machine_serial ?? "—"}</td>
                  <td className="px-3 py-2">{envelope.ticket.urgency_suggested}</td>
                  <td className="px-3 py-2">
                    <span
                      className={`rounded px-2 py-0.5 text-xs ${
                        STATUS_STYLE[envelope.ticket.status] ?? "bg-neutral-200"
                      }`}
                    >
                      {envelope.ticket.status.replaceAll("_", " ")}
                    </span>
                    {envelope.dispatcher_state !== "pending" && (
                      <span className="ml-1 text-xs text-neutral-500">
                        ({envelope.dispatcher_state})
                      </span>
                    )}
                  </td>
                  <td className="px-3 py-2">{envelope.ticket.safety_concern ? "⚠︎ yes" : "—"}</td>
                  <td className="px-3 py-2">{envelope.ticket.duplicate_of ?? "—"}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </section>

      {selected && ticket && (
        <section className="grid gap-4 lg:grid-cols-[2fr_1fr]">
          <div className="space-y-3 rounded-lg border border-neutral-300 bg-white p-4">
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-semibold">{selected.ticket_id}</h2>
              <button
                type="button"
                onClick={() => setRaw((open) => !open)}
                className="rounded border border-neutral-300 px-2 py-1 text-xs hover:bg-neutral-100"
              >
                {raw ? "Hide" : "Show"} raw JSON
              </button>
            </div>

            <Field label="Summary">{ticket.issue_summary_en}</Field>
            <Field label="Symptoms">{ticket.symptoms.join(" · ") || "—"}</Field>
            <Field label="Error codes">{ticket.error_codes.join(", ") || "—"}</Field>
            <Field label="Machine">
              {ticket.machine_serial ?? "not identified"}{" "}
              <span className="text-neutral-500">
                ({ticket.machine_match.replaceAll("_", " ")}
                {ticket.machine_type ? `, ${ticket.machine_type}` : ""})
              </span>
            </Field>
            <Field label="Site">{ticket.site_id ?? "—"}</Field>
            <Field label="Urgency">
              {ticket.urgency_suggested} — {ticket.urgency_reason}
            </Field>
            <Field label="Still missing">
              {ticket.missing_info.length === 0 ? (
                "nothing"
              ) : (
                <span className="text-amber-800">{ticket.missing_info.join(", ")}</span>
              )}
            </Field>

            <div>
              <span className="text-xs tracking-wide text-neutral-500 uppercase">
                Customer asked for
              </span>
              <p dir="auto" className="font-medium">
                {ticket.customer_requested_time ?? "—"}
              </p>
              {ticket.customer_requested_time && (
                <p className="text-xs text-neutral-600">
                  Requested, not agreed. English meaning is in the notes below.
                </p>
              )}
            </div>

            <Field label="Contract level (dispatcher only)">
              {ticket.contract_level_on_record ?? "none on record"}
            </Field>
            <Field label="Notes for the dispatcher">{ticket.notes_for_dispatcher || "—"}</Field>

            <div>
              <span className="text-xs tracking-wide text-neutral-500 uppercase">Attachments</span>
              {ticket.attachments.length === 0 ? (
                <p>—</p>
              ) : (
                <ul className="space-y-2">
                  {ticket.attachments.map((attachment) => (
                    <li key={attachment.file} className="rounded border border-neutral-200 p-2">
                      <p className="text-sm">{attachment.description_en}</p>
                      {attachment.transcript_original && (
                        <p dir="auto" className="mt-1 text-sm">
                          “{attachment.transcript_original}”
                        </p>
                      )}
                      {attachment.transcript_en && (
                        <p className="text-sm text-neutral-600">
                          English: {attachment.transcript_en}
                        </p>
                      )}
                      {attachment.type === "voice" ? (
                        <audio
                          controls
                          className="mt-1 w-56"
                          src={`/api/media?path=${encodeURIComponent(attachment.file)}`}
                        />
                      ) : (
                        /* eslint-disable-next-line @next/next/no-img-element */
                        <img
                          alt={attachment.description_en}
                          className="mt-1 max-h-40 rounded"
                          src={`/api/media?path=${encodeURIComponent(attachment.file)}`}
                        />
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div>
              <span className="text-xs tracking-wide text-neutral-500 uppercase">
                Original messages
              </span>
              <ul className="list-disc space-y-1 pl-5 text-sm">
                {ticket.original_messages.map((message, index) => (
                  <li key={`${index}-${message.slice(0, 12)}`} dir="auto">
                    {message}
                  </li>
                ))}
              </ul>
            </div>

            {raw && (
              <pre className="max-h-96 overflow-auto rounded bg-neutral-900 p-2 text-[11px] text-neutral-100">
                {JSON.stringify(selected, null, 2)}
              </pre>
            )}
          </div>

          <div className="space-y-4">
            <div className="space-y-2 rounded-lg border border-neutral-300 bg-white p-4">
              <h3 className="font-semibold">Confirm a visit</h3>

              {blockedReason && (
                <p className="rounded bg-amber-50 p-2 text-sm text-amber-900">{blockedReason}</p>
              )}

              <label className="block text-sm">
                Date
                <input
                  type="date"
                  value={date}
                  onChange={(event) => setDate(event.target.value)}
                  className="mt-1 w-full rounded border border-neutral-300 px-2 py-1"
                />
              </label>
              <div className="flex gap-2">
                <label className="block flex-1 text-sm">
                  From
                  <input
                    type="time"
                    value={windowFrom}
                    onChange={(event) => setWindowFrom(event.target.value)}
                    className="mt-1 w-full rounded border border-neutral-300 px-2 py-1"
                  />
                </label>
                <label className="block flex-1 text-sm">
                  To
                  <input
                    type="time"
                    value={windowTo}
                    onChange={(event) => setWindowTo(event.target.value)}
                    className="mt-1 w-full rounded border border-neutral-300 px-2 py-1"
                  />
                </label>
              </div>
              <label className="block text-sm">
                Your name
                <input
                  value={dispatcherName}
                  onChange={(event) => setDispatcherName(event.target.value)}
                  placeholder="Who is confirming this"
                  className="mt-1 w-full rounded border border-neutral-300 px-2 py-1"
                />
              </label>

              {!ticket.customer_verified && (
                <label className="flex items-start gap-2 rounded bg-amber-50 p-2 text-sm">
                  <input
                    type="checkbox"
                    checked={calledBack}
                    onChange={(event) => setCalledBack(event.target.checked)}
                    className="mt-1"
                  />
                  <span>
                    I called the customer back and verified them.{" "}
                    <span className="text-neutral-600">
                      Required: this number is not on the records.
                    </span>
                  </span>
                </label>
              )}

              <button
                type="button"
                onClick={() => void approve()}
                disabled={working || blockedReason !== null}
                className="w-full rounded bg-blue-700 px-3 py-2 text-sm font-medium text-white disabled:opacity-50"
              >
                {working ? "Working…" : "Approve and send the confirmation"}
              </button>
            </div>

            <div className="space-y-2 rounded-lg border border-neutral-300 bg-white p-4">
              <h3 className="font-semibold">Reject</h3>
              <textarea
                value={rejectReason}
                onChange={(event) => setRejectReason(event.target.value)}
                placeholder="Why is this being rejected?"
                className="w-full rounded border border-neutral-300 px-2 py-1 text-sm"
                rows={2}
              />
              <button
                type="button"
                onClick={() => void reject()}
                disabled={working || selected.dispatcher_state !== "pending"}
                className="w-full rounded border border-neutral-400 px-3 py-2 text-sm disabled:opacity-50"
              >
                Reject ticket
              </button>
              <p className="text-xs text-neutral-500">Rejecting sends the customer nothing.</p>
            </div>

            {result?.sent && (
              <div className="space-y-2 rounded-lg border border-emerald-400 bg-emerald-50 p-4 text-sm">
                <h3 className="font-semibold">Sent to the customer</h3>
                <p className="text-xs text-emerald-900">
                  {result.usedEnglishFallback
                    ? "The translation was rejected, so the English version was sent."
                    : `Sent in ${result.language}.`}
                </p>
                <p dir="auto" className="rounded bg-white p-2">
                  {result.sent}
                </p>
                {result.english && result.english !== result.sent && (
                  <div>
                    <span className="text-xs text-neutral-600">English version (not sent):</span>
                    <p className="rounded bg-white p-2">{result.english}</p>
                  </div>
                )}
              </div>
            )}
          </div>
        </section>
      )}
    </main>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <span className="text-xs tracking-wide text-neutral-500 uppercase">{label}</span>
      <p dir="auto">{children}</p>
    </div>
  );
}
