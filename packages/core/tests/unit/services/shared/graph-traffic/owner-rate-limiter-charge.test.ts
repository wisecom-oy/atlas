/**
 * Issue #796. A connector call that sends more than one request, such as a delta read sending one
 * per page, charges each further request to the mailbox's window without taking a second slot:
 * the request is sent under the slot the call already holds.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DefaultOwnerRateLimiter } from '@/services/shared/graph-traffic/owner-rate-limiter';

const WINDOW_MS = 600_000;
const INTERRUPTED = new Error('Run interrupted by Ctrl+C');

let limiter: DefaultOwnerRateLimiter;

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  limiter.shutdown();
  vi.useRealTimers();
});

describe('DefaultOwnerRateLimiter.charge', () => {
  it('takes window tokens while every slot is held', async () => {
    // A window of 3 tokens and 1 slot, and the slot is taken.
    limiter = new DefaultOwnerRateLimiter({
      window_ms: WINDOW_MS,
      window_capacity: 3,
      max_concurrent_requests: 1,
    });
    await limiter.acquire();

    await limiter.charge();
    await limiter.charge();

    // The window is spent, so the next caller waits for it to slide even after the slot frees.
    limiter.release();
    let admitted = false;
    void limiter.acquire().then(() => (admitted = true));
    await vi.advanceTimersByTimeAsync(WINDOW_MS - 1_000);
    expect(admitted).toBe(false);

    await vi.advanceTimersByTimeAsync(2_000);
    expect(admitted).toBe(true);
  });

  it('waits for the window when it is spent, and stops waiting once cancelled', async () => {
    limiter = new DefaultOwnerRateLimiter({
      window_ms: WINDOW_MS,
      window_capacity: 1,
      max_concurrent_requests: 1,
    });
    await limiter.acquire();
    const controller = new AbortController();

    const charging = limiter.charge(1, controller.signal).catch((err: unknown) => err);
    await vi.advanceTimersByTimeAsync(60_000);
    controller.abort(INTERRUPTED);

    expect(await charging).toBe(INTERRUPTED);
  });
});
