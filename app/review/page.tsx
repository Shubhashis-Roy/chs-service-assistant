"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";

import type {
  ReviewGroupView,
  ReviewStatus,
  ReviewView,
} from "@/src/core/partB/review.ts";

/**
 * Part B's human step: approve, edit or reject the draft work orders that came
 * out of the overnight triage.
 *
 * Thin on purpose. Every rule - what a status means, that a rejection needs a
 * reason, that an edit keeps the original, that the history only grows - lives
 * in src/core/partB/review.ts and is reached through two API routes. The types
 * below are imported as types only, so nothing from node ends up in the bundle.
 *
 * There is no send button anywhere on this page, and no route behind it that
 * could send anything. Approving records a decision; a person still carries it
 * out. That is the whole point of the step.
 */

/** The same teal as the chat and dispatcher pages, so they read as one tool. */
const BRAND = "#075E54";

const STATUS_BADGE: Record<ReviewStatus, string> = {
  pending: "bg-neutral-200 text-neutral-800",
  approved: "bg-green-100 text-green-900",
  edited_approved: "bg-emerald-100 text-emerald-900",
  rejected: "bg-red-100 text-red-900",
};

const STATUS_FILTERS: { value: string; label: string }[] = [
  { value: "", label: "Any status" },
  { value: "pending", label: "Pending" },
  { value: "approved", label: "Approved" },
  { value: "edited_approved", label: "Edited and approved" },
  { value: "rejected", label: "Rejected" },
];

const DIRECTION_LABEL: Record<string, string> = {
  held: "held",
  too_low: "too low",
  too_high: "too high",
  none: "no bill effect",
};

const URGENCY_LABEL: Record<string, string> = {
  today: "TODAY",
  this_week: "this week",
  scheduled: "scheduled",
  monitor: "monitor",
};

const URGENCY_STYLE: Record<string, string> = {
  today: "bg-red-100 text-red-900",
  this_week: "bg-amber-100 text-amber-900",
  scheduled: "bg-blue-100 text-blue-900",
  monitor: "bg-neutral-200 text-neutral-700",
};

interface ViewResponse {
  view?: ReviewView | null;
  error?: string;
}

function money(value: number, currency: string): string {
  return `${currency} ${value.toFixed(2)}`;
}

/** Where a sentence came from. The figures are always code's; the prose is not. */
function Provenance({ source }: { source: "fact" | "template" | "ai" }) {
  const label =
    source === "fact"
      ? "from the data"
      : source === "ai"
        ? "AI wording, checked against the facts"
        : "template wording";
  const style =
    source === "fact"
      ? "bg-neutral-200 text-neutral-700"
      : source === "ai"
        ? "bg-violet-100 text-violet-900"
        : "bg-sky-100 text-sky-900";
  return <span className={`rounded px-1.5 py-0.5 text-[11px] ${style}`}>{label}</span>;
}

export default function ReviewPage() {
  const [view, setView] = useState<ReviewView | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [night, setNight] = useState<string>("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [reviewer, setReviewer] = useState("");
  const [ownerFilter, setOwnerFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [mode, setMode] = useState<"none" | "edit" | "reject">("none");
  const [draft, setDraft] = useState("");
  const [reason, setReason] = useState("");
  const [working, setWorking] = useState(false);

  // Deliberately not remembered, not even for the next job in the same list:
  // a morning's jobs are split between people, and a name left in the box is
  // a decision signed by whoever happened to review the one before it.
  const named = reviewer.trim() !== "";

  const load = useCallback(
    (wanted?: string): Promise<void> =>
      fetch(`/api/review/night${wanted ? `?night=${encodeURIComponent(wanted)}` : ""}`)
        .then((response) => response.json() as Promise<ViewResponse>)
        .then((data) => {
          if (data.error) setError(data.error);
          else {
            setView(data.view ?? null);
            if (data.view) setNight(data.view.night);
            setError(null);
          }
        })
        .catch(() => setError("Could not read the triage. Is the server still running?"))
        .finally(() => setLoaded(true)),
    [],
  );

  useEffect(() => {
    void load();
  }, [load]);

  const groups = useMemo(() => view?.groups ?? [], [view]);
  const selected = groups.find((group) => group.id === selectedId) ?? null;

  const owners = useMemo(() => {
    const seen = new Map<string, string>();
    for (const group of groups) seen.set(group.owner, group.ownerLabel);
    return [...seen.entries()].sort((a, b) => a[1].localeCompare(b[1]));
  }, [groups]);

  const shown = groups.filter(
    (group) =>
      (ownerFilter === "" || group.owner === ownerFilter) &&
      (statusFilter === "" || group.status === statusFilter),
  );

  const close = useCallback((): void => {
    setSelectedId(null);
    setMode("none");
    setReason("");
    setReviewer("");
    setError(null);
  }, []);

  function open(group: ReviewGroupView): void {
    setSelectedId(group.id);
    setMode("none");
    setDraft(group.decision?.editedText ?? group.draftText);
    setReason("");
    setReviewer("");
    setError(null);
    setNotice(null);
  }

  // A panel over the page closes the way every other one does.
  useEffect(() => {
    if (!selectedId) return;
    function closeOnEscape(event: KeyboardEvent): void {
      if (event.key === "Escape") close();
    }
    document.addEventListener("keydown", closeOnEscape);
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", closeOnEscape);
      document.body.style.overflow = previous;
    };
  }, [selectedId, close]);

  async function decide(action: "approve" | "edit" | "reject"): Promise<void> {
    if (!selected || !view) return;
    setWorking(true);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch("/api/review/decision", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          night: view.night,
          groupId: selected.id,
          action,
          reviewer,
          reason: action === "reject" ? reason : undefined,
          text: action === "edit" ? draft : undefined,
        }),
      });
      const data = (await response.json()) as ViewResponse;
      if (data.error) {
        setError(data.error);
        return;
      }
      if (data.view) setView(data.view);
      setMode("none");
      setReason("");
      setNotice(
        action === "reject"
          ? `${selected.id} rejected. Nothing was sent.`
          : `${selected.id} ${action === "edit" ? "edited and " : ""}approved. Nothing was sent.`,
      );
    } catch {
      setError("Could not record the decision.");
    } finally {
      setWorking(false);
    }
  }

  const currency = view?.tariff.currency ?? "AED";

  return (
    <main className="mx-auto max-w-6xl space-y-4 p-4 sm:p-6">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold">Morning triage review</h1>
          <p className="text-sm text-neutral-600">
            Last night&apos;s billing flags, grouped into jobs and ranked. A person decides what
            happens to each one.
          </p>
        </div>
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => void load(night || undefined)}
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

      <p className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm font-medium text-amber-900">
        Drafts only. Approving does not send anything. Every work order below still has to be
        carried out by a person.
      </p>

      {error && !selected && (
        <p className="rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-900">
          {error}
        </p>
      )}
      {notice && !selected && (
        <p className="rounded-md border border-green-300 bg-green-50 p-3 text-sm text-green-900">
          {notice}
        </p>
      )}

      {loaded && view === null && (
        <section className="rounded-lg border border-neutral-300 bg-white p-6">
          <h2 className="font-medium">No triage run yet</h2>
          <p className="mt-1 text-sm text-neutral-600">
            Run <code className="rounded bg-neutral-100 px-1 py-0.5">npm run triage</code>, then
            refresh this page. It writes{" "}
            <code className="rounded bg-neutral-100 px-1 py-0.5">
              data/partB/&lt;night&gt;/triage.json
            </code>
            .
          </p>
        </section>
      )}

      {view && (
        <>
          <section className="rounded-lg border border-neutral-300 bg-white p-4">
            <div className="flex flex-wrap items-baseline justify-between gap-3">
              <h2 className="font-medium">
                Night of {view.night}{" "}
                <span className="text-sm font-normal text-neutral-500">
                  {view.totals.flagRows} flag rows, {view.totals.meters} meters,{" "}
                  {view.totals.groups} jobs
                </span>
              </h2>
              {view.nights.length > 1 && (
                <label className="text-sm text-neutral-600">
                  Night{" "}
                  <select
                    value={view.night}
                    onChange={(event) => {
                      setSelectedId(null);
                      setNight(event.target.value);
                      void load(event.target.value);
                    }}
                    className="rounded border border-neutral-300 px-2 py-1 text-sm"
                  >
                    {view.nights.map((option) => (
                      <option key={option} value={option}>
                        {option}
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </div>

            {/* Three different conversations, never added together. */}
            <dl className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <Total
                label="Bill held"
                hint="cannot be billed until fixed"
                total={view.totals.byDirection.held}
                currency={currency}
              />
              <Total
                label="Bill too low"
                hint="revenue we are not billing"
                total={view.totals.byDirection.too_low}
                currency={currency}
              />
              <Total
                label="Bill too high"
                hint="possible credit if it stands"
                total={view.totals.byDirection.too_high}
                currency={currency}
              />
              <div className="rounded border border-neutral-200 bg-neutral-50 p-3">
                <dt className="text-xs tracking-wide text-neutral-500 uppercase">No bill effect</dt>
                <dd className="mt-1 text-lg font-semibold">
                  {view.totals.noBillEffectGroups} job(s)
                </dd>
                <dd className="text-xs text-neutral-600">still ranked for urgency</dd>
              </div>
            </dl>

            {view.totals.aedIfBilledUnchecked !== null && (
              <p className="mt-3 text-sm text-neutral-700">
                <span className="font-medium">If tonight&apos;s register faults were billed
                unchecked:</span>{" "}
                {money(view.totals.aedIfBilledUnchecked, currency)} — a negative figure means the
                bill would come out as a credit.
              </p>
            )}

            <p className="mt-2 text-xs text-neutral-500">
              {view.counts.pending} pending, {view.counts.approved} approved,{" "}
              {view.counts.edited_approved} edited and approved, {view.counts.rejected} rejected.
              {view.orphanedDecisions > 0 &&
                ` ${view.orphanedDecisions} earlier decision(s) no longer match a job in this triage and are back to pending.`}
            </p>
          </section>

          {view.infoNotes.length > 0 && (
            <section className="rounded-lg border border-neutral-300 bg-white p-4">
              <h2 className="font-medium">No action needed</h2>
              <p className="text-sm text-neutral-600">
                Flags the night&apos;s own readings explain. No work order, nobody sent.
              </p>
              <ul className="mt-2 space-y-1 text-sm">
                {view.infoNotes.map((note) => (
                  <li key={note.id}>
                    <span className="font-medium">
                      {note.buildingName}, {note.rule}, {note.meterCount} meter(s) (
                      {note.meterIds.join(", ")}) — {note.headline}.
                    </span>{" "}
                    <span className="text-neutral-600">{note.detail}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}

          <section className="flex flex-wrap items-end gap-3 rounded-lg border border-neutral-300 bg-white p-3">
            <label className="text-sm">
              <span className="block text-xs text-neutral-600">Owner</span>
              <select
                value={ownerFilter}
                onChange={(event) => setOwnerFilter(event.target.value)}
                className="mt-0.5 rounded border border-neutral-300 px-2 py-1 text-sm"
              >
                <option value="">Any owner</option>
                {owners.map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <label className="text-sm">
              <span className="block text-xs text-neutral-600">Status</span>
              <select
                value={statusFilter}
                onChange={(event) => setStatusFilter(event.target.value)}
                className="mt-0.5 rounded border border-neutral-300 px-2 py-1 text-sm"
              >
                {STATUS_FILTERS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
            <span className="ml-auto text-xs text-neutral-500">
              Showing {shown.length} of {groups.length} jobs
            </span>
          </section>

          <section className="overflow-x-auto rounded-lg border border-neutral-300 bg-white">
            <table className="w-full text-left text-sm">
              <thead className="bg-neutral-100 text-xs tracking-wide text-neutral-600 uppercase">
                <tr>
                  <th className="px-3 py-2">#</th>
                  <th className="px-3 py-2">Job</th>
                  <th className="px-3 py-2">Building</th>
                  <th className="px-3 py-2">Owner</th>
                  <th className="px-3 py-2">Urgency</th>
                  <th className="px-3 py-2">Bill</th>
                  <th className="px-3 py-2 text-right">{currency}/night</th>
                  <th className="px-3 py-2 text-right">{currency} total</th>
                  <th className="px-3 py-2">Confidence</th>
                  <th className="px-3 py-2 text-right">Meters</th>
                  <th className="px-3 py-2">Text</th>
                  <th className="px-3 py-2">Review</th>
                </tr>
              </thead>
              <tbody>
                {shown.length === 0 && (
                  <tr>
                    <td colSpan={12} className="px-3 py-6 text-center text-neutral-500">
                      No jobs match these filters.
                    </td>
                  </tr>
                )}
                {shown.map((group) => (
                  <tr
                    key={group.id}
                    onClick={() => open(group)}
                    className={`cursor-pointer border-t border-neutral-200 hover:bg-neutral-50 ${
                      selectedId === group.id ? "ring-2 ring-blue-400 ring-inset" : ""
                    }`}
                  >
                    <td className="px-3 py-2 text-neutral-500">{group.rank}</td>
                    <td className="px-3 py-2">
                      <span className="font-medium">{group.title}</span>
                      <span className="block text-xs text-neutral-500">
                        {group.id} · {group.rule} {group.rulePlain}
                      </span>
                    </td>
                    <td className="px-3 py-2">{group.buildingName}</td>
                    <td className="px-3 py-2">{group.ownerLabel}</td>
                    <td className="px-3 py-2">
                      <span
                        className={`rounded px-2 py-0.5 text-xs ${
                          URGENCY_STYLE[group.urgency] ?? "bg-neutral-200"
                        }`}
                      >
                        {URGENCY_LABEL[group.urgency] ?? group.urgency}
                      </span>
                    </td>
                    <td className="px-3 py-2">{DIRECTION_LABEL[group.direction]}</td>
                    <td className="px-3 py-2 text-right tabular-nums">
                      {group.aedPerNight.toFixed(2)}
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums">
                      {group.aedTotal.toFixed(2)}
                    </td>
                    <td className="px-3 py-2">{group.confidence.replace("_", " ")}</td>
                    <td className="px-3 py-2 text-right">{group.meterCount}</td>
                    <td className="px-3 py-2">
                      <span
                        className={`rounded px-2 py-0.5 text-xs ${
                          group.textSource === "ai"
                            ? "bg-violet-100 text-violet-900"
                            : "bg-sky-100 text-sky-900"
                        }`}
                      >
                        {group.textSource === "ai" ? "AI" : "template"}
                      </span>
                    </td>
                    <td className="px-3 py-2">
                      <span className={`rounded px-2 py-0.5 text-xs ${STATUS_BADGE[group.status]}`}>
                        {group.statusLabel}
                      </span>
                      {/* Who said so, on the row itself: a morning's jobs are
                          split between people, and "approved" on its own does
                          not say who to go back to. */}
                      {group.decisionLine && (
                        <span className="mt-1 block text-xs text-neutral-600">
                          {group.decisionLine}
                        </span>
                      )}
                      {group.decision?.reason && (
                        <span className="block text-xs text-neutral-500">
                          Reason: {group.decision.reason}
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        </>
      )}

      {selected && view && (
        <div className="fixed inset-0 z-40 flex justify-end">
          <button
            type="button"
            aria-label="Close the job"
            onClick={close}
            className="absolute inset-0 cursor-default bg-neutral-900/40"
          />

          <aside
            role="dialog"
            aria-modal="true"
            aria-label={`Job ${selected.id}`}
            className="relative flex h-full w-full flex-col overflow-hidden border-l border-neutral-300 bg-neutral-50 shadow-2xl md:w-[85%] lg:w-[70%]"
          >
            <div className="flex items-start justify-between gap-3 border-b border-neutral-200 bg-white px-5 py-3">
              <div>
                <h2 className="text-lg font-semibold">{selected.title}</h2>
                <p className="text-xs text-neutral-500">
                  {selected.id} · rank {selected.rank} · {selected.buildingName} ·{" "}
                  {selected.rule} {selected.rulePlain} ({selected.severity})
                </p>
              </div>
              <div className="flex items-center gap-2">
                <span
                  className={`rounded px-2 py-0.5 text-xs ${STATUS_BADGE[selected.status]}`}
                >
                  {selected.statusLabel}
                </span>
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
            {notice && (
              <p className="border-b border-green-200 bg-green-50 px-5 py-3 text-sm font-medium text-green-900">
                {notice}
              </p>
            )}

            <div className="grid flex-1 gap-4 overflow-y-auto p-5 lg:grid-cols-[1fr_1fr]">
              <div className="space-y-4">
                <section className="rounded-lg border border-neutral-300 bg-white p-4">
                  <h3 className="flex items-center gap-2 font-medium">
                    The facts <Provenance source="fact" />
                  </h3>
                  <dl className="mt-2 grid grid-cols-2 gap-2 text-sm">
                    <Fact label="Owner" value={selected.ownerLabel} />
                    <Fact
                      label="Urgency"
                      value={URGENCY_LABEL[selected.urgency] ?? selected.urgency}
                    />
                    <Fact label="Bill" value={DIRECTION_LABEL[selected.direction] ?? ""} />
                    <Fact label="Confidence" value={selected.confidence.replace("_", " ")} />
                    <Fact
                      label={`${currency}/night`}
                      value={money(selected.aedPerNight, currency)}
                    />
                    <Fact label={`${currency} total`} value={money(selected.aedTotal, currency)} />
                    {selected.aedIfBilledUnchecked !== null && (
                      <Fact
                        label="If billed unchecked"
                        value={money(selected.aedIfBilledUnchecked, currency)}
                      />
                    )}
                    <Fact label="Meters" value={String(selected.meterCount)} />
                  </dl>
                  <p className="mt-3 text-sm text-neutral-700">
                    <span className="font-medium">Why this confidence:</span>{" "}
                    {selected.group.confidenceReason}
                  </p>
                  <p className="mt-1 text-sm text-neutral-700">
                    <span className="font-medium">Why this urgency:</span>{" "}
                    {selected.urgencyLine}
                  </p>
                  <p className="mt-1 text-sm text-neutral-700">
                    <span className="font-medium">Why these meters are together:</span>{" "}
                    {selected.group.links.join("; ")}
                  </p>
                  {selected.group.calloutNote && (
                    <p className="mt-1 text-sm text-neutral-700">
                      <span className="font-medium">Dashboard call-out:</span>{" "}
                      {selected.group.calloutNote}
                    </p>
                  )}
                  {selected.group.notes.map((note) => (
                    <p key={note} className="mt-1 text-sm text-neutral-700">
                      <span className="font-medium">Note:</span> {note}
                    </p>
                  ))}
                </section>

                <section className="rounded-lg border border-neutral-300 bg-white p-4">
                  <h3 className="flex items-center gap-2 font-medium">
                    Meters <Provenance source="fact" />
                  </h3>
                  <table className="mt-2 w-full text-left text-sm">
                    <thead className="text-xs tracking-wide text-neutral-500 uppercase">
                      <tr>
                        <th className="py-1">Meter</th>
                        <th className="py-1">Unit</th>
                        <th className="py-1">Floor</th>
                        <th className="py-1">Gateway</th>
                        <th className="py-1">Nights in a row</th>
                        <th className="py-1">First flagged</th>
                      </tr>
                    </thead>
                    <tbody>
                      {selected.meters.map((meter) => (
                        <tr key={meter.meterId} className="border-t border-neutral-100">
                          <td className="py-1 font-mono text-xs">{meter.meterId}</td>
                          <td className="py-1">{meter.unit || "—"}</td>
                          <td className="py-1">{meter.floor}</td>
                          <td className="py-1">{meter.gatewayId || "—"}</td>
                          <td className="py-1">{meter.nightsInARow}</td>
                          <td className="py-1">{meter.firstFlaggedNight || "—"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </section>

                <section className="rounded-lg border border-neutral-300 bg-white p-4">
                  <h3 className="font-medium">How the money was worked out</h3>
                  {/* One line per method. Nine meters held the same way is one
                      finding; the per-meter figures are a click away. */}
                  <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-neutral-700">
                    {selected.moneyBasis.summary.map((line) => (
                      <li key={line}>{line}</li>
                    ))}
                  </ul>
                  {selected.moneyBasis.perMeter.length > 0 && (
                    <details className="mt-2">
                      <summary className="cursor-pointer text-sm text-neutral-600">
                        Meter by meter ({selected.moneyBasis.perMeter.length})
                      </summary>
                      <ul className="mt-2 space-y-1 text-xs text-neutral-700">
                        {selected.moneyBasis.perMeter.map((entry) => (
                          <li key={entry.meterId}>
                            <span className="font-mono">{entry.meterId}</span> — {entry.line}
                          </li>
                        ))}
                      </ul>
                    </details>
                  )}
                  <details className="mt-3">
                    <summary className="cursor-pointer text-sm text-neutral-600">
                      Assumptions behind every figure on this page
                    </summary>
                    <ul className="mt-2 list-disc space-y-1 pl-5 text-xs text-neutral-600">
                      {view.assumptions.map((line) => (
                        <li key={line}>{line}</li>
                      ))}
                    </ul>
                  </details>
                </section>
              </div>

              <div className="space-y-4">
                <section className="rounded-lg border border-neutral-300 bg-white p-4">
                  <h3 className="flex items-center gap-2 font-medium">
                    What has gone wrong{" "}
                    <Provenance source={selected.textSource === "ai" ? "ai" : "template"} />
                  </h3>
                  <p className="mt-2 text-sm text-neutral-800">
                    {selected.group.causeText ?? selected.group.cause}
                  </p>
                  {selected.group.causeText && (
                    <details className="mt-2">
                      <summary className="cursor-pointer text-xs text-neutral-500">
                        The cause the code decided <Provenance source="fact" />
                      </summary>
                      <p className="mt-1 text-sm text-neutral-700">{selected.group.cause}</p>
                    </details>
                  )}
                  {/* One plain line. What actually went wrong - a provider
                      error, a failed fact check - is in triage.json and the
                      run log, which is where it is useful. */}
                  {selected.textNote && (
                    <p className="mt-2 text-xs text-neutral-500">{selected.textNote}</p>
                  )}
                </section>

                <section className="rounded-lg border border-neutral-300 bg-white p-4">
                  <h3 className="flex items-center gap-2 font-medium">
                    Draft work order{" "}
                    <Provenance source={selected.textSource === "ai" ? "ai" : "template"} />
                  </h3>
                  <p className="mt-2 text-sm font-medium">{selected.group.workOrder.title}</p>
                  <p className="mt-1 text-sm text-neutral-700">
                    <span className="font-medium">Where:</span> {selected.group.workOrder.where}
                  </p>
                  <p className="mt-1 text-sm text-neutral-700">
                    <span className="font-medium">Why it matters:</span>{" "}
                    {selected.group.workOrder.whyItMatters}
                  </p>
                  <p className="mt-1 text-sm text-neutral-700">
                    <span className="font-medium">Urgency:</span>{" "}
                    {URGENCY_LABEL[selected.group.workOrder.urgency] ??
                      selected.group.workOrder.urgency}
                  </p>
                  <p className="mt-2 text-sm font-medium">What to check</p>
                  <ul className="mt-1 list-disc space-y-1 pl-5 text-sm text-neutral-700">
                    {selected.group.workOrder.whatToCheck.map((check) => (
                      <li key={check}>{check}</li>
                    ))}
                  </ul>
                  <p className="mt-2 text-xs text-neutral-500">
                    Status: {selected.group.workOrder.status} — nothing has been sent.
                    {selected.textNote ? ` ${selected.textNote}` : ""}
                  </p>
                </section>

                {selected.decision && (
                  <section className="rounded-lg border border-neutral-300 bg-white p-4">
                    <h3 className="font-medium">Last decision</h3>
                    <p className="mt-1 text-sm font-medium text-neutral-800">
                      {selected.decisionLine}
                    </p>
                    {selected.decision.reason && (
                      <p className="mt-1 text-sm text-neutral-700">
                        <span className="font-medium">Reason:</span> {selected.decision.reason}
                      </p>
                    )}
                    {selected.decision.editedText && (
                      <>
                        <p className="mt-2 text-sm font-medium">The edited version</p>
                        <pre className="mt-1 overflow-x-auto rounded bg-neutral-50 p-2 text-xs whitespace-pre-wrap">
                          {selected.decision.editedText}
                        </pre>
                        <details className="mt-2">
                          <summary className="cursor-pointer text-xs text-neutral-500">
                            The draft it replaced
                          </summary>
                          <pre className="mt-1 overflow-x-auto rounded bg-neutral-50 p-2 text-xs whitespace-pre-wrap">
                            {selected.decision.originalText}
                          </pre>
                        </details>
                      </>
                    )}
                    {selected.earlier.length > 0 && (
                      <details className="mt-3">
                        <summary className="cursor-pointer text-xs text-neutral-600">
                          Earlier decisions on this job ({selected.earlier.length})
                        </summary>
                        <ul className="mt-2 space-y-2 text-xs text-neutral-700">
                          {selected.earlier.map((entry) => (
                            <li key={entry.seq} className="border-l-2 border-neutral-200 pl-2">
                              <span className="block">{entry.line}</span>
                              {entry.reason && (
                                <span className="block text-neutral-500">
                                  Reason: {entry.reason}
                                </span>
                              )}
                              {entry.editedText && (
                                <pre className="mt-1 overflow-x-auto rounded bg-neutral-50 p-2 whitespace-pre-wrap">
                                  {entry.editedText}
                                </pre>
                              )}
                            </li>
                          ))}
                        </ul>
                      </details>
                    )}

                    <p className="mt-2 text-xs text-neutral-500">
                      A decision can be changed. The earlier one is kept in review.json.
                    </p>
                  </section>
                )}

                <section className="rounded-lg border border-neutral-300 bg-white p-4">
                  <h3 className="font-medium">Your decision</h3>
                  <p className="mt-1 text-xs text-neutral-500">
                    Recorded against your name and the time. Nothing is sent either way.
                  </p>

                  {/* The name belongs to the decision, not to the session: it
                      sits on the job, next to the buttons, and starts empty
                      every time one is opened. */}
                  <label className="mt-3 block text-sm font-medium" htmlFor="reviewer">
                    Your name
                  </label>
                  <input
                    id="reviewer"
                    value={reviewer}
                    onChange={(event) => setReviewer(event.target.value)}
                    placeholder="e.g. Aisha"
                    aria-describedby="reviewer-hint"
                    className="mt-1 w-full max-w-xs rounded border border-neutral-300 px-2 py-1 text-sm"
                  />
                  <p id="reviewer-hint" className="mt-1 text-xs text-neutral-500">
                    {named
                      ? "This job's decision will be recorded in your name."
                      : "Type your name to approve, edit or reject this job. Jobs are reviewed by different people, so it is not carried over."}
                  </p>

                  {mode === "none" && (
                    <div className="mt-3 flex flex-wrap gap-2">
                      <button
                        type="button"
                        disabled={working || !named}
                        onClick={() => void decide("approve")}
                        className="rounded px-3 py-1.5 text-sm font-medium text-white disabled:opacity-50"
                        style={{ background: BRAND }}
                      >
                        Approve
                      </button>
                      <button
                        type="button"
                        disabled={working}
                        onClick={() => {
                          setDraft(selected.decision?.editedText ?? selected.draftText);
                          setMode("edit");
                        }}
                        className="rounded border border-neutral-300 px-3 py-1.5 text-sm hover:bg-neutral-100"
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        disabled={working}
                        onClick={() => setMode("reject")}
                        className="rounded border border-red-300 px-3 py-1.5 text-sm text-red-800 hover:bg-red-50"
                      >
                        Reject
                      </button>
                    </div>
                  )}

                  {mode === "edit" && (
                    <div className="mt-3 space-y-2">
                      <label className="block text-sm font-medium" htmlFor="draft">
                        The work order, in your words
                      </label>
                      <textarea
                        id="draft"
                        value={draft}
                        onChange={(event) => setDraft(event.target.value)}
                        rows={14}
                        className="w-full rounded border border-neutral-300 p-2 font-mono text-xs"
                      />
                      <p className="text-xs text-neutral-500">
                        The draft you are replacing is kept, so the change can be read back later.
                      </p>
                      <div className="flex gap-2">
                        <button
                          type="button"
                          disabled={working || !named}
                          onClick={() => void decide("edit")}
                          className="rounded px-3 py-1.5 text-sm font-medium text-white disabled:opacity-50"
                          style={{ background: BRAND }}
                        >
                          Save and approve
                        </button>
                        <button
                          type="button"
                          onClick={() => setMode("none")}
                          className="rounded border border-neutral-300 px-3 py-1.5 text-sm hover:bg-neutral-100"
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  )}

                  {mode === "reject" && (
                    <div className="mt-3 space-y-2">
                      <label className="block text-sm font-medium" htmlFor="reason">
                        Why is this wrong? (required)
                      </label>
                      <textarea
                        id="reason"
                        value={reason}
                        onChange={(event) => setReason(event.target.value)}
                        rows={4}
                        placeholder="e.g. The meter was replaced last week; this is the old register."
                        className="w-full rounded border border-neutral-300 p-2 text-sm"
                      />
                      <div className="flex gap-2">
                        <button
                          type="button"
                          disabled={working || !named}
                          onClick={() => void decide("reject")}
                          className="rounded bg-red-700 px-3 py-1.5 text-sm font-medium text-white disabled:opacity-50"
                        >
                          Reject this job
                        </button>
                        <button
                          type="button"
                          onClick={() => setMode("none")}
                          className="rounded border border-neutral-300 px-3 py-1.5 text-sm hover:bg-neutral-100"
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  )}
                </section>
              </div>
            </div>
          </aside>
        </div>
      )}
    </main>
  );
}

function Total({
  label,
  hint,
  total,
  currency,
}: {
  label: string;
  hint: string;
  total: { aedPerNight: number; aedTotal: number; groups: number; meters: number };
  currency: string;
}) {
  return (
    <div className="rounded border border-neutral-200 bg-neutral-50 p-3">
      <dt className="text-xs tracking-wide text-neutral-500 uppercase">{label}</dt>
      <dd className="mt-1 text-lg font-semibold tabular-nums">
        {money(total.aedPerNight, currency)}
        <span className="text-xs font-normal text-neutral-500"> /night</span>
      </dd>
      <dd className="text-xs text-neutral-600">
        {money(total.aedTotal, currency)} so far · {total.groups} job(s), {total.meters} meter(s)
      </dd>
      <dd className="text-xs text-neutral-500">{hint}</dd>
    </div>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-xs text-neutral-500">{label}</dt>
      <dd className="font-medium">{value}</dd>
    </div>
  );
}

function HomeIcon() {
  return (
    <svg viewBox="0 0 20 20" fill="currentColor" className="h-4 w-4" aria-hidden="true">
      <path d="M10 2.5 2.5 9h2V17h4v-4.5h3V17h4V9h2L10 2.5Z" />
    </svg>
  );
}

function CloseIcon() {
  return (
    <svg viewBox="0 0 20 20" fill="currentColor" className="h-4 w-4" aria-hidden="true">
      <path d="M6.3 5 5 6.3 8.7 10 5 13.7 6.3 15 10 11.3 13.7 15 15 13.7 11.3 10 15 6.3 13.7 5 10 8.7 6.3 5Z" />
    </svg>
  );
}
