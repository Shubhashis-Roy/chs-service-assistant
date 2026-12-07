/**
 * One message per case at a time.
 *
 * A case lives in a file: load, change, write. Two requests for the same case
 * running at once would both load the old state and the second write would
 * erase the first - which, on a double-clicked send button, means a lost
 * message or a duplicate ticket. Work for one case is therefore queued.
 *
 * Different cases still run in parallel; the queue is per case id.
 */

const chains = new Map<string, Promise<unknown>>();

export function withCaseLock<T>(caseId: string, work: () => Promise<T>): Promise<T> {
  const previous = chains.get(caseId) ?? Promise.resolve();
  // Swallow the previous failure so one error cannot block the case forever.
  const next = previous.then(work, work);
  chains.set(
    caseId,
    next.then(
      () => undefined,
      () => undefined,
    ),
  );
  return next;
}

export function resetCaseLocksForTests(): void {
  chains.clear();
}
