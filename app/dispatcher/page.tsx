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

interface PanelSite {
  site_id: string;
  name: string;
  area: string;
  access_notes: string;
}

interface PanelMachine {
  serial: string;
  model: string;
  type: string;
  location_in_site: string;
}

/** Looked up from the register by the API. Internal only; never shown in chat. */
interface CustomerPanel {
  verified: boolean;
  phone: string;
  customer_id: string | null;
  company: string | null;
  contact_name: string | null;
  contact_role: string | null;
  site: PanelSite | null;
  machine: PanelMachine | null;
  stated_name: string | null;
  stated_company: string | null;
  stated_site: string | null;
}

interface ApprovalResponse {
  error?: string;
  envelope?: Envelope;
  sent?: string;
  english?: string;
  language?: string;
  usedEnglishFallback?: boolean;
}

/**
 * Every time on this page is Dubai time and says so. A dispatcher reading an
 * unlabelled timestamp in their own browser's zone could agree a visit for
 * the wrong hour, and the customer is the one who waits in.
 */
const DUBAI = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Dubai",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

function dubaiTime(iso: string): string {
  const when = new Date(iso);
  if (Number.isNaN(when.getTime())) return iso;
  // en-GB gives "08/12/2026, 10:30"; the comma reads badly next to a label.
  return `${DUBAI.format(when).replace(",", "")} Dubai`;
}

/** The same teal as the chat page's bar, so the two pages look related. */
const BRAND = "#075E54";

/**
 * Checked here as well as in the API. The API is the real guard; this is so
 * the dispatcher learns the form is incomplete without a round trip, and
 * learns about EVERY empty field at once rather than one per attempt.
 */
const APPROVAL_FIELDS = [
  { key: "date", label: "a date" },
  { key: "windowFrom", label: "a start time" },
  { key: "windowTo", label: "an end time" },
  { key: "dispatcherName", label: "your name" },
] as const;

type ApprovalField = (typeof APPROVAL_FIELDS)[number]["key"];

function listWords(items: string[]): string {
  if (items.length <= 1) return items[0] ?? "";
  return `${items.slice(0, -1).join(", ")} and ${items.at(-1) ?? ""}`;
}

const STATUS_STYLE: Record<string, string> = {
  pending_dispatcher_review: "bg-blue-100 text-blue-900",
  needs_info: "bg-amber-100 text-amber-900",
  escalated_to_human_now: "bg-red-100 text-red-900",
};

export default function DispatcherPage() {
  const [envelopes, setEnvelopes] = useState<Envelope[]>([]);
  const [panels, setPanels] = useState<Record<string, CustomerPanel>>({});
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
  /** Which approval fields were empty on the last attempt, so they can be marked. */
  const [missing, setMissing] = useState<ApprovalField[]>([]);

  // Written as a promise chain, not async/await: the state updates then happen
  // in callbacks, which is what the React lint rule wants from an effect.
  const load = useCallback(
    (): Promise<void> =>
      fetch("/api/dispatcher/queue")
        .then(
          (response) =>
            response.json() as Promise<{
              envelopes?: Envelope[];
              panels?: Record<string, CustomerPanel>;
              error?: string;
            }>,
        )
        .then((data) => {
          if (data.error) setError(data.error);
          else {
            setEnvelopes(data.envelopes ?? []);
            setPanels(data.panels ?? {});
          }
        })
        .catch(() => setError("Could not read the queue. Is the server still running?")),
    [],
  );

  useEffect(() => {
    void load();
  }, [load]);

  const selected = envelopes.find((entry) => entry.ticket_id === selectedId) ?? null;
  const ticket = selected?.ticket ?? null;
  const panel = selectedId ? (panels[selectedId] ?? null) : null;
  const close = useCallback((): void => {
    setSelectedId(null);
    setResult(null);
    setError(null);
    setMissing([]);
  }, []);

  /** Typing into a field it complained about should clear the complaint. */
  function fill(field: ApprovalField, set: (value: string) => void) {
    return (value: string): void => {
      set(value);
      setMissing((old) => old.filter((name) => name !== field));
      setError(null);
    };
  }

  const fieldStyle = (field: ApprovalField): string =>
    missing.includes(field)
      ? "border-red-400 bg-red-50 ring-1 ring-red-300"
      : "border-neutral-300";

  // A panel over the page has to close the way every other one does, or the
  // only way out is hunting for the X.
  useEffect(() => {
    if (!selectedId) return;

    function closeOnEscape(event: KeyboardEvent): void {
      if (event.key === "Escape") close();
    }
    document.addEventListener("keydown", closeOnEscape);
    // The queue behind the drawer scrolling under the cursor reads as a bug.
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", closeOnEscape);
      document.body.style.overflow = previous;
    };
  }, [selectedId, close]);

  const decided = selected !== null && selected.dispatcher_state !== "pending";
  const blockedReason =
    ticket?.status === "needs_info"
      ? `This ticket is still missing information (${ticket.missing_info.join(", ") || "unknown"}). Complete it before confirming a visit.`
      : null;

  async function approve(): Promise<void> {
    if (!selected) return;

    const values: Record<ApprovalField, string> = { date, windowFrom, windowTo, dispatcherName };
    const blank = APPROVAL_FIELDS.filter((field) => !values[field.key].trim());
    if (blank.length > 0) {
      setMissing(blank.map((field) => field.key));
      setError(
        `Before confirming a visit, please fill in ${listWords(blank.map((field) => field.label))}.`,
      );
      return;
    }

    setMissing([]);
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
          <Link
            href="/"
            className="flex items-center gap-1.5 rounded px-3 py-1.5 text-sm font-medium text-white shadow-sm transition hover:brightness-110"
            style={{ background: BRAND }}
          >
            <HomeIcon />
            Home
          </Link>
        </div>
      </header>

      {/* While the drawer is open it covers this, so the same message is
          shown inside the drawer instead. */}
      {error && !selected && (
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
                    {dubaiTime(envelope.created_at)}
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
        <div className="fixed inset-0 z-40 flex justify-end">
          {/* Dimming the queue is what makes the drawer read as "on top of"
              rather than "part of" the page. Clicking it closes, as expected. */}
          <button
            type="button"
            aria-label="Close the ticket"
            onClick={close}
            className="absolute inset-0 cursor-default bg-neutral-900/40"
          />

          <aside
            role="dialog"
            aria-modal="true"
            aria-label={`Ticket ${selected.ticket_id}`}
            /* Wider than the usual half-screen slide-over: this one carries a
               summary, the customer record and the approval form side by side,
               and at 50% the two columns are too narrow to read. */
            className="relative flex h-full w-full flex-col overflow-hidden border-l border-neutral-300 bg-neutral-50 shadow-2xl md:w-[85%] lg:w-[70%]"
          >
            <div className="flex items-start justify-between gap-3 border-b border-neutral-200 bg-white px-5 py-3">
              <div>
                <h2 className="text-lg font-semibold">{selected.ticket_id}</h2>
                <p className="text-xs text-neutral-500">
                  Created {dubaiTime(selected.created_at)}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setRaw((open) => !open)}
                  className="rounded border border-neutral-300 px-2 py-1 text-xs hover:bg-neutral-100"
                >
                  {raw ? "Hide" : "Show"} raw JSON
                </button>
                <button
                  type="button"
                  onClick={close}
                  aria-label="Close"
                  className="flex h-8 w-8 items-center justify-center rounded-full text-neutral-500 hover:bg-neutral-100 hover:text-neutral-900"
                >
                  <CloseIcon />
                </button>
              </div>
            </div>

            {error && (
              <p
                role="alert"
                className="border-b border-red-200 bg-red-50 px-5 py-3 text-sm font-medium text-red-900"
              >
                {error}
              </p>
            )}

            <div className="grid flex-1 gap-4 overflow-y-auto p-5 lg:grid-cols-[2fr_1fr]">
          <div className="space-y-3 rounded-lg border border-neutral-300 bg-white p-4">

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
            {panel && <CustomerCard panel={panel} />}

            {decided && selected ? (
              <DecidedCard envelope={selected} />
            ) : (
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
                  onChange={(event) => fill("date", setDate)(event.target.value)}
                  className={`mt-1 w-full rounded border px-2 py-1 ${fieldStyle("date")}`}
                />
              </label>
              <div className="flex gap-2">
                <label className="block flex-1 text-sm">
                  From
                  <input
                    type="time"
                    value={windowFrom}
                    onChange={(event) => fill("windowFrom", setWindowFrom)(event.target.value)}
                    className={`mt-1 w-full rounded border px-2 py-1 ${fieldStyle("windowFrom")}`}
                  />
                </label>
                <label className="block flex-1 text-sm">
                  To
                  <input
                    type="time"
                    value={windowTo}
                    onChange={(event) => fill("windowTo", setWindowTo)(event.target.value)}
                    className={`mt-1 w-full rounded border px-2 py-1 ${fieldStyle("windowTo")}`}
                  />
                </label>
              </div>
              <label className="block text-sm">
                Your name
                <input
                  value={dispatcherName}
                  onChange={(event) => fill("dispatcherName", setDispatcherName)(event.target.value)}
                  placeholder="Who is confirming this"
                  className={`mt-1 w-full rounded border px-2 py-1 ${fieldStyle("dispatcherName")}`}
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
            )}

            {!decided && (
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
            )}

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
            </div>
          </aside>
        </div>
      )}
    </main>
  );
}

function HomeIcon() {
  return (
    <svg viewBox="0 0 24 24" className="h-4 w-4 fill-none stroke-current" aria-hidden="true">
      <path
        d="M3 10.5 12 3l9 7.5M5.5 9.5V20h13V9.5M9.5 20v-5.5h5V20"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function CloseIcon() {
  return (
    <svg viewBox="0 0 24 24" className="h-5 w-5 fill-none stroke-current" aria-hidden="true">
      <path d="M6 6l12 12M18 6 6 18" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  );
}

/**
 * A ticket somebody has already decided. The form is replaced rather than
 * disabled: a greyed-out date box invites a second dispatcher to try anyway,
 * and the only thing they actually need to see is what was agreed and who
 * agreed it.
 */
function DecidedCard({ envelope }: { envelope: Envelope }) {
  const approved = envelope.dispatcher_state === "approved";
  return (
    <div
      className={`space-y-2 rounded-lg border p-4 ${
        approved ? "border-emerald-400 bg-emerald-50" : "border-neutral-400 bg-neutral-100"
      }`}
    >
      <h3 className="font-semibold">{approved ? "Visit confirmed" : "Rejected"}</h3>
      {approved ? (
        <dl className="space-y-1 text-sm">
          <PanelRow label="Confirmed for">{envelope.confirmed_visit ?? "—"}</PanelRow>
          <PanelRow label="By">{envelope.dispatcher_name ?? "—"}</PanelRow>
          <PanelRow label="Agreed at">{dubaiTime(envelope.updated_at)}</PanelRow>
        </dl>
      ) : (
        <dl className="space-y-1 text-sm">
          <PanelRow label="Reason">{envelope.rejected_reason ?? "—"}</PanelRow>
          <PanelRow label="Rejected at">{dubaiTime(envelope.updated_at)}</PanelRow>
        </dl>
      )}
      <p className="text-xs text-neutral-600">
        {approved
          ? "The customer has been sent this time. Confirming again would send a second, contradictory message."
          : "The customer was sent nothing. A human decides what happens next."}
      </p>
    </div>
  );
}

/**
 * Who the dispatcher is about to phone. For a verified sender this is the
 * register; for an unverified one it is only what they claimed, and the panel
 * says so in red rather than quietly showing claims in the same style as
 * facts. None of it is ever sent to the customer.
 */
function CustomerCard({ panel }: { panel: CustomerPanel }) {
  if (!panel.verified) {
    return (
      <div className="space-y-2 rounded-lg border border-red-300 bg-red-50 p-4">
        <h3 className="font-semibold text-red-900">
          UNVERIFIED — details as stated by the sender
        </h3>
        <p className="text-xs text-red-800">
          Nothing below is from our records. Call back on this number and confirm identity before
          booking anything.
        </p>
        <dl className="space-y-1 text-sm">
          <PanelRow label="Phone">{panel.phone}</PanelRow>
          <PanelRow label="Says their name is">{panel.stated_name ?? "not given"}</PanelRow>
          <PanelRow label="Says the company is">{panel.stated_company ?? "not given"}</PanelRow>
          <PanelRow label="Says the site is">{panel.stated_site ?? "not given"}</PanelRow>
        </dl>
      </div>
    );
  }

  return (
    <div className="space-y-2 rounded-lg border border-neutral-300 bg-white p-4">
      <h3 className="font-semibold">
        Customer <span className="text-xs font-normal text-neutral-500">(from our records)</span>
      </h3>
      <dl className="space-y-1 text-sm">
        <PanelRow label="Company">
          {panel.company ?? "—"}
          {panel.customer_id && (
            <span className="ml-1 text-neutral-500">({panel.customer_id})</span>
          )}
        </PanelRow>
        <PanelRow label="Contact">
          {panel.contact_name ?? "—"}
          {panel.contact_role && <span className="ml-1 text-neutral-500">({panel.contact_role})</span>}
        </PanelRow>
        <PanelRow label="Phone">
          {panel.phone}
          <span className="ml-2 rounded bg-green-100 px-1.5 py-0.5 text-xs text-green-900">
            verified
          </span>
        </PanelRow>
      </dl>

      <div>
        <span className="text-xs tracking-wide text-neutral-500 uppercase">Site</span>
        {panel.site ? (
          <div className="text-sm">
            <p className="font-medium">
              {panel.site.name}{" "}
              <span className="font-normal text-neutral-500">
                — {panel.site.area} ({panel.site.site_id})
              </span>
            </p>
            {panel.site.access_notes && (
              <p className="mt-0.5 text-neutral-600">Access: {panel.site.access_notes}</p>
            )}
          </div>
        ) : (
          <p className="text-sm text-amber-800">Not confirmed yet.</p>
        )}
      </div>

      <div>
        <span className="text-xs tracking-wide text-neutral-500 uppercase">Matched machine</span>
        {panel.machine ? (
          <div className="text-sm">
            <p className="font-medium">
              {panel.machine.model}{" "}
              <span className="font-normal text-neutral-500">({panel.machine.type})</span>
            </p>
            <p className="text-neutral-600">
              {panel.machine.serial} · {panel.machine.location_in_site}
            </p>
          </div>
        ) : (
          <p className="text-sm text-amber-800">No machine matched to our records yet.</p>
        )}
      </div>
    </div>
  );
}

function PanelRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex justify-between gap-3">
      <dt className="shrink-0 text-neutral-500">{label}</dt>
      <dd className="text-right break-words">{children}</dd>
    </div>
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
