/**
 * Client-side requests-per-minute cap. The free Gemini tier rejects bursts, and
 * a rejected request still costs us a round trip and a retry, so it is cheaper
 * to wait here than to be told off by the API.
 */
export interface RateLimiter {
  acquire: () => Promise<void>;
}

export interface RateLimiterOptions {
  maxPerMinute: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export function createRateLimiter({
  maxPerMinute,
  now = Date.now,
  sleep = defaultSleep,
}: RateLimiterOptions): RateLimiter {
  const windowMs = 60_000;
  const timestamps: number[] = [];
  // Serialised so that concurrent callers queue instead of all seeing the same
  // free slot and firing at once.
  let queue: Promise<void> = Promise.resolve();

  async function take(): Promise<void> {
    for (;;) {
      const cutoff = now() - windowMs;
      while (timestamps.length > 0 && timestamps[0]! <= cutoff) timestamps.shift();

      if (timestamps.length < maxPerMinute) {
        timestamps.push(now());
        return;
      }

      await sleep(Math.max(1, timestamps[0]! + windowMs - now()));
    }
  }

  return {
    acquire() {
      const next = queue.then(take);
      // Keep the chain alive even if a caller's turn rejects.
      queue = next.catch(() => undefined);
      return next;
    },
  };
}
