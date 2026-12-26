import 'reflect-metadata';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { run_with_abort_signal } from '@wisecom/atlas-core/services/shared/graph-traffic/graph-request-context';
import { logger } from '@wisecom/atlas-core/utils/logger';
import type { Client } from '@microsoft/microsoft-graph-client';
import { ThrottledError } from '@wisecom/atlas-types';
import { GraphMailboxDiscoveryAdapter } from '@/adapters/graph-mailbox-discovery.adapter';

/**
 * Issue #1140: one purpose lookup that spent its budget failed discovery, but the other four
 * workers kept their own retry loops. They sent more lookups for up to one budget after the failure
 * was reported, and held the command open. The retry wrapper is real here, under fake timers.
 */

const HOUR_MS = 60 * 60 * 1000;
const gateway_timeout = (): Error =>
  Object.assign(new Error('gateway timeout'), { statusCode: 504 });
/** Refused at once: the wait it asks for is above the cap, so the call's budget counts as spent. */
const throttled_beyond_cap = (): Error =>
  Object.assign(new Error('throttled'), {
    statusCode: 429,
    headers: new Headers({ 'retry-after': '7200' }),
  });

/** Rejects with `err` after `ms`, as a slow request does. */
async function fail_after(ms: number, err: Error): Promise<never> {
  await new Promise((resolve) => setTimeout(resolve, ms));
  throw err;
}

/** A discovery over 20 unlicensed users whose purpose lookups are answered by `answer`. */
function discovery_with(answer: (user_id: string) => Promise<unknown>): {
  discovery: GraphMailboxDiscoveryAdapter;
  lookups: Array<{ user_id: string; at: number }>;
} {
  const lookups: Array<{ user_id: string; at: number }> = [];
  const started_at = Date.now();
  const users = Array.from({ length: 20 }, (_, i) => ({ id: `u${i}`, mail: `u${i}@example.com` }));
  const get = async (url: string): Promise<unknown> => {
    if (url.startsWith('/users?')) return { value: users };
    const user_id = /^\/users\/(u\d+)\/mailboxSettings/.exec(url)?.[1];
    if (user_id === undefined) throw new Error('no Reports.Read.All');
    lookups.push({ user_id, at: Date.now() - started_at });
    return await answer(user_id);
  };
  const api = (url: string): unknown => {
    const chain = { header: () => chain, get: () => get(url) };
    return chain;
  };
  return {
    discovery: new GraphMailboxDiscoveryAdapter({ api } as unknown as Client),
    lookups,
  };
}

/** Records how `run` settled and when, without waiting for it. */
function observe(run: Promise<unknown>): { error?: unknown; at?: number } {
  const seen: { error?: unknown; at?: number } = {};
  const started_at = Date.now();
  run.catch((err: unknown) => {
    seen.error = err;
    seen.at = Date.now() - started_at;
  });
  return seen;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(logger, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('mailbox purpose lookups after one of them exhausted its budget (issue #1140)', () => {
  it('sends no further lookup and leaves no retry wait behind', async () => {
    // u0 exhausts after 10 s. By then u1 is waiting out a backoff, and u2 to u4 are in flight.
    const { discovery, lookups } = discovery_with((user_id) => {
      if (user_id === 'u0') return fail_after(10_000, throttled_beyond_cap());
      if (user_id === 'u1') return fail_after(0, gateway_timeout());
      return fail_after(30_000, gateway_timeout());
    });

    const outcome = observe(discovery.list_tenant_mailboxes('t1'));
    await vi.advanceTimersByTimeAsync(10_000);

    expect(outcome.at).toBe(10_000);
    expect(outcome.error).toBeInstanceOf(ThrottledError);
    const sent = lookups.length;
    const timers_left = vi.getTimerCount();

    await vi.advanceTimersByTimeAsync(HOUR_MS);
    expect(lookups.slice(sent)).toEqual([]);
    // The stub's own three request timers; the retry loops held none.
    expect(timers_left).toBeLessThanOrEqual(3);
    expect(new Set(lookups.map((lookup) => lookup.user_id)).size).toBe(5);
    expect(logger.warn).not.toHaveBeenCalledWith(expect.stringContaining('Could not resolve'));
  });

  it('still stops with the reason of the run when the run is cancelled', async () => {
    const { discovery, lookups } = discovery_with(() => fail_after(1_000, gateway_timeout()));
    const run = new AbortController();
    const reason = new Error('cancelled by the operator');

    const outcome = observe(
      run_with_abort_signal(run.signal, () => discovery.list_tenant_mailboxes('t1')),
    );
    await vi.advanceTimersByTimeAsync(500);
    run.abort(reason);
    await vi.advanceTimersByTimeAsync(HOUR_MS);

    expect(outcome).toEqual({ error: reason, at: 500 });
    expect(lookups).toHaveLength(5);
  });
});
