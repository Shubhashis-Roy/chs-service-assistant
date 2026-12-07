"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";

/**
 * The customer's side. It knows nothing about the service desk's rules: it
 * posts a message to /api/chat/message and shows whatever came back. Anything
 * that looks like a decision here (what to reply, whether to make a ticket,
 * what a customer may be told) was made in src/core.
 */

interface Contact {
  phone: string;
  company: string;
  name: string;
}

interface Sample {
  label: string;
  kind: "voice" | "image";
  file: string;
}

interface TranscriptMessage {
  ts: string;
  role: "customer" | "assistant" | "dispatcher";
  text: string;
  language: string | null;
  fallback: string | null;
  attachment: { kind: "voice" | "image"; path: string } | null;
}

interface ChatState {
  phone: string;
  caseId: string;
  exists: boolean;
  verified: boolean | null;
  replyLanguage: string | null;
  turnCount: number;
  messages: TranscriptMessage[];
  ticketId: string | null;
  ticketStatus: string | null;
  dispatcherState: string | null;
  confirmedVisit: string | null;
  ticket: Record<string, unknown> | null;
  logFile: string;
}

interface Violation {
  code: string;
  detail: string;
}

interface PendingAttachment {
  kind: "voice" | "image";
  label: string;
  file?: File;
  sample?: string;
}

const POLL_MS = 3_000;

const STATUS_STYLE: Record<string, string> = {
  pending_dispatcher_review: "bg-blue-100 text-blue-900",
  needs_info: "bg-amber-100 text-amber-900",
  escalated_to_human_now: "bg-red-100 text-red-900",
};

export default function ChatPage() {
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [samples, setSamples] = useState<Sample[]>([]);
  const [phone, setPhone] = useState("");
  const [customPhone, setCustomPhone] = useState("");
  const [useCustom, setUseCustom] = useState(false);

  const [state, setState] = useState<ChatState | null>(null);
  const [text, setText] = useState("");
  const [pending, setPending] = useState<PendingAttachment | null>(null);
  const [sending, setSending] = useState(false);
  const [notices, setNotices] = useState<string[]>([]);
  const [blocks, setBlocks] = useState<Violation[]>([]);
  const [panelOpen, setPanelOpen] = useState(false);

  const voiceInput = useRef<HTMLInputElement>(null);
  const imageInput = useRef<HTMLInputElement>(null);
  const bottom = useRef<HTMLDivElement>(null);
  // Stops a 3-second poll from landing on top of a send that is still running.
  const busy = useRef(false);

  useEffect(() => {
    fetch("/api/contacts")
      .then((response) => response.json() as Promise<{ contacts?: Contact[] }>)
      .then((data) => {
        setContacts(data.contacts ?? []);
        const first = data.contacts?.[0];
        if (first) setPhone(first.phone);
      })
      .catch(() => setNotices((old) => [...old, "Could not load the contact list."]));

    fetch("/api/samples")
      .then((response) => response.json() as Promise<{ samples?: Sample[] }>)
      .then((data) => setSamples(data.samples ?? []))
      .catch(() => undefined);
  }, []);

  const activePhone = useCustom ? customPhone.trim() : phone;

  // Written as a promise chain, not async/await: the state update then happens
  // in a callback, which is what the React lint rule wants from an effect.
  const refresh = useCallback((): Promise<void> => {
    if (!activePhone || busy.current) return Promise.resolve();
    return fetch(`/api/chat/state?phone=${encodeURIComponent(activePhone)}`)
      .then((response) => response.json() as Promise<ChatState & { error?: string }>)
      .then((data) => {
        if (!data.error) setState(data);
      })
      .catch(() => {
        // A failed poll is not worth interrupting the conversation for.
      });
  }, [activePhone]);

  // A dispatcher's confirmation arrives from another page, so we look for it.
  useEffect(() => {
    void refresh();
    const timer = setInterval(() => void refresh(), POLL_MS);
    return () => clearInterval(timer);
  }, [refresh]);

  useEffect(() => {
    bottom.current?.scrollIntoView({ behavior: "smooth" });
  }, [state?.messages.length, sending]);

  function note(message: string): void {
    setNotices((old) => [...old, message]);
  }

  /**
   * Changing sender means a different conversation, so clear what is on screen
   * instead of letting the old customer's messages linger until the next poll.
   */
  function clearScreen(): void {
    setState(null);
    setBlocks([]);
    setNotices([]);
  }

  async function send(): Promise<void> {
    if (!activePhone) {
      note("Choose a sender first.");
      return;
    }
    if (!pending && !text.trim()) {
      // An empty send is a real case the assistant handles, so it is allowed.
      note("Nothing to send — type a message, or attach a file.");
      return;
    }

    const form = new FormData();
    form.set("phone", activePhone);
    if (pending) {
      form.set("kind", pending.kind);
      if (pending.sample) form.set("sample", pending.sample);
      else if (pending.file) form.set("file", pending.file);
    } else {
      form.set("kind", "text");
      form.set("text", text);
    }

    setSending(true);
    busy.current = true;
    try {
      const response = await fetch("/api/chat/message", { method: "POST", body: form });
      const data = (await response.json()) as { error?: string; guardrailBlocks?: Violation[] };
      if (data.error) note(data.error);
      else setBlocks(data.guardrailBlocks ?? []);

      setText("");
      setPending(null);
      if (voiceInput.current) voiceInput.current.value = "";
      if (imageInput.current) imageInput.current.value = "";
    } catch {
      note("The message could not be sent. Is the server still running?");
    } finally {
      setSending(false);
      busy.current = false;
      await refresh();
    }
  }

  async function reset(): Promise<void> {
    if (!activePhone) return;
    busy.current = true;
    try {
      await fetch("/api/chat/reset", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ phone: activePhone }),
      });
      setBlocks([]);
      setNotices([]);
    } catch {
      note("Could not start a new conversation.");
    } finally {
      busy.current = false;
      await refresh();
    }
  }

  return (
    <main className="mx-auto flex max-w-6xl flex-col gap-4 p-4 sm:p-6">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold">Chat (customer side)</h1>
          <p className="text-sm text-neutral-600">
            Stands in for WhatsApp. Pick a sender, or use a number that is not on the records.
          </p>
        </div>
        <Link href="/" className="text-sm text-blue-700 underline">
          Home
        </Link>
      </header>

      <section className="flex flex-wrap items-end gap-3 rounded-lg border border-neutral-300 bg-white p-3">
        <label className="text-sm">
          <span className="block text-neutral-500">Sender</span>
          <select
            className="mt-1 w-72 rounded border border-neutral-300 px-2 py-1"
            value={useCustom ? "__custom" : phone}
            onChange={(event) => {
              const value = event.target.value;
              clearScreen();
              if (value === "__custom") setUseCustom(true);
              else {
                setUseCustom(false);
                setPhone(value);
              }
            }}
          >
            {contacts.map((contact) => (
              <option key={contact.phone} value={contact.phone}>
                {contact.phone} ({contact.company} – {contact.name})
              </option>
            ))}
            <option value="__custom">Custom number…</option>
          </select>
        </label>

        {useCustom && (
          <label className="text-sm">
            <span className="block text-neutral-500">Custom number</span>
            <input
              className="mt-1 w-56 rounded border border-neutral-300 px-2 py-1"
              placeholder="+971500009999"
              value={customPhone}
              onChange={(event) => {
                clearScreen();
                setCustomPhone(event.target.value);
              }}
            />
          </label>
        )}

        <button
          type="button"
          onClick={() => void reset()}
          className="rounded border border-neutral-300 px-3 py-1 text-sm hover:bg-neutral-100"
        >
          New conversation
        </button>

        <button
          type="button"
          onClick={() => setPanelOpen((open) => !open)}
          className="ml-auto rounded border border-neutral-300 px-3 py-1 text-sm hover:bg-neutral-100"
        >
          {panelOpen ? "Hide" : "Show"} internal view
        </button>
      </section>

      <div className="flex flex-col gap-4 lg:flex-row">
        <section className="flex min-h-[28rem] flex-1 flex-col rounded-lg border border-neutral-300 bg-neutral-50">
          <div className="flex-1 space-y-2 overflow-y-auto p-3">
            {state?.messages.length === 0 && (
              <p className="py-8 text-center text-sm text-neutral-500">
                No messages yet. Say what is wrong with the equipment.
              </p>
            )}

            {state?.messages.map((message, index) => (
              <Bubble key={`${message.ts}-${index}`} message={message} />
            ))}

            {sending && (
              <div className="max-w-[75%] rounded-lg bg-white px-3 py-2 text-sm text-neutral-500 shadow-sm">
                typing…
              </div>
            )}

            {notices.map((notice, index) => (
              <p
                key={`${notice}-${index}`}
                className="mx-auto w-fit rounded bg-amber-100 px-3 py-1 text-center text-xs text-amber-900"
              >
                {notice}
              </p>
            ))}
            <div ref={bottom} />
          </div>

          <div className="space-y-2 border-t border-neutral-300 bg-white p-3">
            {pending && (
              <p className="flex items-center gap-2 text-xs text-neutral-600">
                <span className="rounded bg-neutral-200 px-2 py-0.5">
                  {pending.kind === "voice" ? "Voice note" : "Photo"}: {pending.label}
                </span>
                <button
                  type="button"
                  className="text-blue-700 underline"
                  onClick={() => setPending(null)}
                >
                  remove
                </button>
              </p>
            )}

            <div className="flex gap-2">
              <input
                className="flex-1 rounded border border-neutral-300 px-3 py-2"
                dir="auto"
                placeholder="Type a message…"
                value={text}
                disabled={sending}
                onChange={(event) => setText(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.shiftKey) {
                    event.preventDefault();
                    void send();
                  }
                }}
              />
              <button
                type="button"
                onClick={() => void send()}
                disabled={sending}
                className="rounded bg-emerald-700 px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
              >
                {sending ? "Sending…" : "Send"}
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-3 text-xs text-neutral-600">
              <label className="cursor-pointer rounded border border-neutral-300 px-2 py-1 hover:bg-neutral-100">
                Attach voice note
                <input
                  ref={voiceInput}
                  type="file"
                  accept="audio/*"
                  className="hidden"
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    if (file) setPending({ kind: "voice", label: file.name, file });
                  }}
                />
              </label>

              <label className="cursor-pointer rounded border border-neutral-300 px-2 py-1 hover:bg-neutral-100">
                Attach photo
                <input
                  ref={imageInput}
                  type="file"
                  accept="image/*"
                  className="hidden"
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    if (file) setPending({ kind: "image", label: file.name, file });
                  }}
                />
              </label>

              <label className="flex items-center gap-1">
                Sample files
                <select
                  className="rounded border border-neutral-300 px-2 py-1"
                  value={pending?.sample ?? ""}
                  onChange={(event) => {
                    const chosen = samples.find((sample) => sample.file === event.target.value);
                    setPending(
                      chosen
                        ? { kind: chosen.kind, label: chosen.label, sample: chosen.file }
                        : null,
                    );
                  }}
                >
                  <option value="">(none)</option>
                  {samples.map((sample) => (
                    <option key={sample.file} value={sample.file}>
                      {sample.label}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          </div>
        </section>

        {panelOpen && <InternalPanel state={state} blocks={blocks} />}
      </div>
    </main>
  );
}

function Bubble({ message }: { message: TranscriptMessage }) {
  if (message.role === "customer") {
    return (
      <div className="flex justify-end">
        <div
          dir="auto"
          className="max-w-[75%] rounded-lg bg-emerald-100 px-3 py-2 text-sm whitespace-pre-wrap shadow-sm"
        >
          {message.text || <span className="text-neutral-500">(no text)</span>}
          {message.attachment && <Attachment attachment={message.attachment} />}
        </div>
      </div>
    );
  }

  const fromDispatcher = message.role === "dispatcher";
  return (
    <div className="flex justify-start">
      <div
        dir="auto"
        className={`max-w-[75%] rounded-lg px-3 py-2 text-sm whitespace-pre-wrap shadow-sm ${
          fromDispatcher ? "border border-blue-300 bg-blue-50" : "bg-white"
        }`}
      >
        {fromDispatcher && (
          <span className="mb-1 block text-[11px] font-semibold tracking-wide text-blue-800 uppercase">
            Dispatcher
          </span>
        )}
        {message.text}
      </div>
    </div>
  );
}

function Attachment({ attachment }: { attachment: { kind: "voice" | "image"; path: string } }) {
  const source = `/api/media?path=${encodeURIComponent(attachment.path)}`;
  if (attachment.kind === "voice") {
    return <audio controls src={source} className="mt-2 w-56" />;
  }
  return (
    <a href={source} target="_blank" rel="noreferrer">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={source} alt="Photo sent by the customer" className="mt-2 max-h-40 rounded" />
    </a>
  );
}

function InternalPanel({ state, blocks }: { state: ChatState | null; blocks: Violation[] }) {
  return (
    <aside className="w-full shrink-0 space-y-3 rounded-lg border border-neutral-400 bg-white p-3 text-sm lg:w-96">
      <h2 className="font-semibold">
        Internal view{" "}
        <span className="font-normal text-neutral-500">(not visible to the customer)</span>
      </h2>

      <dl className="space-y-1">
        <Row label="Case">{state?.caseId ?? "—"}</Row>
        <Row label="Verified sender">
          {state?.verified === null || state?.verified === undefined
            ? "—"
            : state.verified
              ? "yes"
              : "no"}
        </Row>
        <Row label="Reply language">{state?.replyLanguage ?? "—"}</Row>
        <Row label="Customer turns">{state?.turnCount ?? 0}</Row>
        <Row label="Ticket">{state?.ticketId ?? "none yet"}</Row>
        <Row label="Dispatcher">{state?.dispatcherState ?? "—"}</Row>
        <Row label="Confirmed visit">{state?.confirmedVisit ?? "not confirmed"}</Row>
      </dl>

      {state?.ticketStatus && (
        <span
          className={`inline-block rounded px-2 py-0.5 text-xs font-medium ${
            STATUS_STYLE[state.ticketStatus] ?? "bg-neutral-200 text-neutral-800"
          }`}
        >
          {state.ticketStatus.replaceAll("_", " ")}
        </span>
      )}

      <div>
        <h3 className="font-medium">Guardrail blocks this turn</h3>
        {blocks.length === 0 ? (
          <p className="text-neutral-500">None.</p>
        ) : (
          <ul className="list-disc pl-5 text-xs text-red-800">
            {blocks.map((block, index) => (
              <li key={`${block.code}-${index}`}>
                <strong>{block.code}</strong>: {block.detail}
              </li>
            ))}
          </ul>
        )}
      </div>

      <div>
        <h3 className="font-medium">Ticket JSON</h3>
        <pre className="max-h-80 overflow-auto rounded bg-neutral-900 p-2 text-[11px] leading-snug text-neutral-100">
          {state?.ticket ? JSON.stringify(state.ticket, null, 2) : "No ticket yet."}
        </pre>
      </div>

      <p className="text-xs break-all text-neutral-500">Run log: {state?.logFile ?? "—"}</p>
    </aside>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex justify-between gap-2">
      <dt className="text-neutral-500">{label}</dt>
      <dd className="text-right font-medium break-all">{children}</dd>
    </div>
  );
}
