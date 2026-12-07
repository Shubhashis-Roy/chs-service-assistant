import { describe, expect, it } from "vitest";
import { createRateLimiter } from "../src/core/shared/rate-limit.ts";

/** A clock we drive by hand, so the test never actually waits. */
function fakeClock() {
  let now = 0;
  return {
    now: () => now,
    sleep: async (ms: number) => {
      now += ms;
    },
    advance: (ms: number) => {
      now += ms;
    },
  };
}

describe("rate limiter", () => {
  it("lets the first N requests through immediately", async () => {
    const clock = fakeClock();
    const limiter = createRateLimiter({ maxPerMinute: 3, now: clock.now, sleep: clock.sleep });

    await limiter.acquire();
    await limiter.acquire();
    await limiter.acquire();

    expect(clock.now()).toBe(0);
  });

  it("waits for the window to roll before letting the next one through", async () => {
    const clock = fakeClock();
    const limiter = createRateLimiter({ maxPerMinute: 2, now: clock.now, sleep: clock.sleep });

    await limiter.acquire();
    clock.advance(10_000);
    await limiter.acquire();

    await limiter.acquire();

    // The oldest request was at t=0, so the third may only go at t=60_000.
    expect(clock.now()).toBe(60_000);
  });

  it("serialises concurrent callers instead of letting them share a slot", async () => {
    const clock = fakeClock();
    const limiter = createRateLimiter({ maxPerMinute: 1, now: clock.now, sleep: clock.sleep });

    await Promise.all([limiter.acquire(), limiter.acquire(), limiter.acquire()]);

    expect(clock.now()).toBe(120_000);
  });
});
