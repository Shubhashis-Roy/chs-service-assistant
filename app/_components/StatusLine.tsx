"use client";

import { useEffect, useState } from "react";

interface Status {
  llmMode: string;
  model: string;
  simulatedNow: string | null;
  now: string;
  deskStatus: string;
}

/**
 * Fetched in the browser rather than rendered on the server, so the home page
 * stays static and the banner still shows the mode the server is running in
 * right now.
 */
export default function StatusLine() {
  const [status, setStatus] = useState<Status | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetch("/api/status")
      .then((response) => response.json() as Promise<Status & { error?: string }>)
      .then((data) => (data.error ? setError(data.error) : setStatus(data)))
      .catch(() => setError("Could not read the server configuration."));
  }, []);

  if (error) {
    return <p className="mt-6 rounded-md bg-amber-50 p-3 text-sm text-amber-900">{error}</p>;
  }
  if (!status) return <p className="mt-6 text-sm text-neutral-500">Checking configuration…</p>;

  return (
    <dl className="mt-6 grid grid-cols-2 gap-x-4 gap-y-1 rounded-md border border-neutral-300 bg-white p-4 text-sm sm:grid-cols-4">
      <div>
        <dt className="text-neutral-500">LLM mode</dt>
        <dd className="font-medium">{status.llmMode}</dd>
      </div>
      <div>
        <dt className="text-neutral-500">Model</dt>
        <dd className="font-medium">{status.model}</dd>
      </div>
      <div>
        <dt className="text-neutral-500">{status.simulatedNow ? "Simulated now" : "Now"}</dt>
        <dd className="font-medium">{status.simulatedNow ?? status.now}</dd>
      </div>
      <div>
        <dt className="text-neutral-500">Dispatcher desk</dt>
        <dd className="font-medium">{status.deskStatus}</dd>
      </div>
    </dl>
  );
}
