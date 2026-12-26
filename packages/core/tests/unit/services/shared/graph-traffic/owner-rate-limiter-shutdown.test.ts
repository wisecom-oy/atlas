import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DefaultOwnerRateLimiterFactory } from '@/services/shared/graph-traffic/owner-rate-limiter';

const LIMITS = { window_ms: 60_000, window_capacity: 2, max_concurrent_requests: 1 };

/** Issue #1136: after shutdown nothing is admitted, whichever wait the caller was in. */
describe('DefaultOwnerRateLimiterFactory.shutdown_all', () => {
  let factory: DefaultOwnerRateLimiterFactory;

  beforeEach(() => {
    vi.useFakeTimers();
    factory = new DefaultOwnerRateLimiterFactory(LIMITS);
  });

  afterEach(() => {
    factory.shutdown_all();
    vi.useRealTimers();
  });

  it('clears the timer of every limiter it created', () => {
    factory.create();
    factory.create();
    expect(vi.getTimerCount()).toBe(2);

    factory.shutdown_all();
    factory.shutdown_all();

    expect(vi.getTimerCount()).toBe(0);
  });

  it('rejects a caller parked on the window, for a first request and for a further one', async () => {
    const limiter = factory.create();
    await limiter.acquire(2);
    const first = limiter.acquire(1);
    const further = limiter.charge(1);

    factory.shutdown_all();

    await expect(first).rejects.toThrow('The run was cancelled');
    await expect(further).rejects.toThrow('The run was cancelled');
  });

  it('rejects a caller that held tokens and waited for a concurrency slot', async () => {
    const limiter = factory.create();
    await limiter.acquire(1);
    const waiting = limiter.acquire(1);
    await vi.advanceTimersByTimeAsync(0);

    factory.shutdown_all();
    limiter.release();

    await expect(waiting).rejects.toThrow('The run was cancelled');
  });

  it('creates limiters that admit nothing and run no timer once shut down', async () => {
    factory.shutdown_all();

    const late = factory.create();

    expect(vi.getTimerCount()).toBe(0);
    await expect(late.acquire(1)).rejects.toThrow('shut down');
  });
});
