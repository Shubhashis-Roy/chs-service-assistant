/**
 * Small response helpers. Everything here is about HTTP shape, not about the
 * service desk: the rules live in src/core.
 */

export function ok<T>(data: T): Response {
  return Response.json(data as Record<string, unknown>);
}

export function badRequest(message: string): Response {
  return Response.json({ error: message }, { status: 400 });
}

export function notFound(message: string): Response {
  return Response.json({ error: message }, { status: 404 });
}

/** The browser gets a sentence; the server log keeps the detail. */
export function failed(error: unknown, fallback: string): Response {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`[api] ${fallback}:`, error);
  return Response.json({ error: message || fallback }, { status: 500 });
}

/**
 * For the customer-facing routes. `error` is text written for a customer;
 * the real one goes to the server log and to `detail`, which only the
 * internal panel reads. A customer must never be shown provider JSON.
 */
export function failedPrivately(error: unknown, customerMessage: string): Response {
  console.error("[api] chat failure:", error);
  return Response.json(
    {
      error: customerMessage,
      detail: error instanceof Error ? `${error.name}: ${error.message}` : String(error),
    },
    { status: 500 },
  );
}

export function requiredString(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`"${field}" is required`);
  }
  return value.trim();
}
