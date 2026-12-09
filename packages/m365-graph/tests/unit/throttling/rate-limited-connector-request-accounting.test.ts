/**
 * Issue #796. A connector call took its request-window tokens once and then sent as many requests
 * as it needed: one per delta page, one per retry. Exchange counts each against the mailbox's
 * 10,000 requests per 10 minutes, so a delta round of ten-message pages sent about 5% more than the
 * window had granted. That stayed harmless while a backup used a third of the budget, and stopped
 * being so once messages were read concurrently and the window became what paces a large mailbox.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  DeltaPageCallback,
  MailboxConnector,
} from '@wisecom/atlas-types/ports/outlook/connector.port';
import { RateLimitedGraphConnector } from '@/throttling/rate-limited-graph-connector.adapter';
import { with_graph_retry } from '@/retry/graph-request-error-handler';
import { run_with_abort_signal } from '@wisecom/atlas-core/services/shared/graph-traffic/graph-request-context';
import { InProcessThrottleCoordinator } from '@wisecom/atlas-core/services/shared/graph-traffic/in-process-throttle-coordinator';
import {
  DefaultOwnerRateLimiter,
  type OwnerRateLimiter,
  type OwnerRateLimiterFactory,
} from '@wisecom/atlas-core/services/shared/graph-traffic/owner-rate-limiter';
import { exchange_limits_with } from './exchange-owner-rate-limits.fixtures';

const TENANT = 'tenant-a';
const MAILBOX = 'mailbox-a';
const WINDOW_MS = 600_000;
const DELTA = {
  messages: [],
  removed_ids: [],
  delta_link: 'https://delta/next',
  delta_reset: false,
};

let throttle: InProcessThrottleCoordinator;
let limiter: DefaultOwnerRateLimiter;
/** Window tokens taken, in order: `acquire` for a call's first request, `charge` for each later one. */
let taken: string[];
let sent: string[];

/** One Graph request through the real retry loop, so the pacing sees it as production does. */
function send(label: string): Promise<void> {
  return with_graph_retry(async () => {
    sent.push(label);
  });
}

/** A factory handing out one limiter whose token takes are recorded. */
function recording_factory(window_capacity: number): OwnerRateLimiterFactory {
  limiter = new DefaultOwnerRateLimiter(exchange_limits_with({ window_capacity }));
  const acquire = limiter.acquire.bind(limiter);
  const charge = limiter.charge.bind(limiter);
  limiter.acquire = async (cost, signal) => {
    await acquire(cost, signal);
    taken.push(`acquire ${cost}`);
  };
  limiter.charge = async (cost, signal) => {
    await charge(cost, signal);
    taken.push(`charge ${cost}`);
  };
  return {
    create: (): OwnerRateLimiter => limiter,
    release_process_hold: () => limiter.release_process_hold(),
    shutdown_all: () => limiter.shutdown(),
  };
}

/** A delta read of `pages` pages, each one request, handing every page to `on_page`. */
function paged_delta(pages: number): MailboxConnector['fetch_delta'] {
  return async (_mailbox, _folder, _link, on_page?: DeltaPageCallback) => {
    for (let page = 1; page <= pages; page++) {
      await send(`delta page ${page}`);
      if ((await on_page?.(page, page, [])) === false) break;
    }
    return DELTA;
  };
}

function connector_over(inner: Partial<MailboxConnector>, window_capacity = 100) {
  return new RateLimitedGraphConnector(
    inner as MailboxConnector,
    recording_factory(window_capacity),
    throttle,
  );
}

beforeEach(() => {
  vi.useFakeTimers();
  throttle = new InProcessThrottleCoordinator();
  taken = [];
  sent = [];
});

afterEach(() => {
  limiter.shutdown();
  throttle.clear();
  vi.useRealTimers();
});

describe('RateLimitedGraphConnector request-window accounting', () => {
  it('charges every delta page after the first, which the call itself paid for', async () => {
    const connector = connector_over({ fetch_delta: paged_delta(3) });

    await connector.fetch_delta(
      { tenant_id: TENANT, mailbox_id: MAILBOX },
      'inbox',
      'https://delta/previous',
      () => true,
    );

    expect(sent).toEqual(['delta page 1', 'delta page 2', 'delta page 3']);
    expect(taken).toEqual(['acquire 1', 'charge 1', 'charge 1']);
  });

  it('charges nothing extra for a call that sends one request', async () => {
    const connector = connector_over({
      fetch_mime: async () => {
        await send('mime');
        return Buffer.from('mime');
      },
    });

    await connector.fetch_mime({ tenant_id: TENANT, mailbox_id: MAILBOX }, 'msg-1');

    expect(taken).toEqual(['acquire 1']);
  });

  it('charges a retried request again', async () => {
    let attempts = 0;
    const connector = connector_over({
      fetch_mime: () =>
        with_graph_retry(async () => {
          attempts++;
          if (attempts === 1) throw Object.assign(new Error('Bad Gateway'), { statusCode: 502 });
          return Buffer.from('mime');
        }),
    });

    const reading = connector.fetch_mime({ tenant_id: TENANT, mailbox_id: MAILBOX }, 'msg-1');
    await vi.advanceTimersByTimeAsync(60_000);
    await reading;

    expect(attempts).toBe(2);
    expect(taken).toEqual(['acquire 1', 'charge 1']);
  });

  it('charges a call made from a page callback for its own requests, not for the delta read', async () => {
    const connector = connector_over({
      fetch_delta: paged_delta(2),
      fetch_mime: async () => {
        await send('mime');
        return Buffer.from('mime');
      },
    });

    await connector.fetch_delta(
      { tenant_id: TENANT, mailbox_id: MAILBOX },
      'inbox',
      'https://delta/previous',
      async () => {
        await connector.fetch_mime({ tenant_id: TENANT, mailbox_id: MAILBOX }, 'msg-1');
        return true;
      },
    );

    expect(sent).toEqual(['delta page 1', 'mime', 'delta page 2', 'mime']);
    // One token per request: the delta's first page, a MIME read, the second page, a MIME read.
    expect(taken).toEqual(['acquire 1', 'acquire 1', 'charge 1', 'acquire 1']);
  });

  it('holds the next delta page back until the window has a token for it', async () => {
    const connector = connector_over({ fetch_delta: paged_delta(2) }, 1);

    let done = false;
    const reading = connector
      .fetch_delta(
        { tenant_id: TENANT, mailbox_id: MAILBOX },
        'inbox',
        'https://delta/previous',
        () => true,
      )
      .then(() => (done = true));
    await vi.advanceTimersByTimeAsync(WINDOW_MS - 1_000);
    expect(sent).toEqual(['delta page 1']);
    expect(done).toBe(false);

    await vi.advanceTimersByTimeAsync(2_000);
    await reading;
    expect(sent).toEqual(['delta page 1', 'delta page 2']);
  });

  it('ends a page wait on the window as soon as the run is cancelled', async () => {
    const connector = connector_over({ fetch_delta: paged_delta(2) }, 1);
    const run = new AbortController();
    const stopped = new Error('Run interrupted by Ctrl+C');

    const reading = run_with_abort_signal(run.signal, () =>
      connector.fetch_delta(
        { tenant_id: TENANT, mailbox_id: MAILBOX },
        'inbox',
        'https://delta/previous',
        () => true,
      ),
    ).catch((err: unknown) => err);
    await vi.advanceTimersByTimeAsync(1_000);
    run.abort(stopped);

    expect(await reading).toBe(stopped);
    expect(sent).toEqual(['delta page 1']);
  });
});
