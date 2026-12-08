/**
 * Issue #796. With a page's messages captured concurrently, a 429 that one read receives must
 * still pause the mailbox: the other workers send nothing to it until the Retry-After has passed.
 * The reads go through the real rate-limited connector and retry loop, so the 429 reaches the
 * mailbox cooldown along the path production requests take.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MailboxConnector } from '@wisecom/atlas-types';
import { RateLimitedGraphConnector, with_graph_retry } from '@wisecom/atlas-m365-graph';
import { InProcessThrottleCoordinator } from '@wisecom/atlas-core/services/shared/graph-traffic/in-process-throttle-coordinator';
import { DefaultOwnerRateLimiterFactory } from '@wisecom/atlas-core/services/shared/graph-traffic/owner-rate-limiter';
import { EXCHANGE_MAILBOX_RATE_LIMITS } from '@/adapters/exchange-mailbox-rate-limits';
import { stub_tenant_context } from '@wisecom/atlas-types/testing/tenant-context/stub-tenant-context';
import { sync_single_folder } from '@/services/backup/folder-sync-executor';
import { MESSAGE_CAPTURE_CONCURRENCY } from '@/services/backup/message-page-capture';
import {
  folder_sync_params,
  mime_of,
  page_messages,
  streamed_round,
} from './concurrent-capture.fixtures';

const RETRY_AFTER_SECONDS = 30;
const RESPONSE_TIME_MS = 100;
const PAGE = page_messages(8);

let throttle: InProcessThrottleCoordinator;
let limited: RateLimitedGraphConnector;
/** The id of the message each `/$value` request was for, in the order the requests were sent. */
let sent: string[];
let in_flight: number;
let peak_in_flight: number;

function throttled(): Error {
  return Object.assign(new Error('Too Many Requests'), {
    statusCode: 429,
    headers: { 'retry-after': String(RETRY_AFTER_SECONDS) },
  });
}

/** One `/$value` request: Graph throttles the first one for msg-1 and serves every other. */
async function send_value_request(message_id: string): Promise<Buffer> {
  const is_throttled = message_id === 'msg-1' && !sent.includes('msg-1');
  sent.push(message_id);
  in_flight++;
  peak_in_flight = Math.max(peak_in_flight, in_flight);
  await new Promise((resolve) => setTimeout(resolve, RESPONSE_TIME_MS / (is_throttled ? 2 : 1)));
  in_flight--;
  if (is_throttled) throw throttled();
  return mime_of(message_id);
}

beforeEach(() => {
  vi.useFakeTimers();
  sent = [];
  in_flight = 0;
  peak_in_flight = 0;
  throttle = new InProcessThrottleCoordinator();
  const inner: Partial<MailboxConnector> = {
    fetch_mime: (_tenant, _owner, message_id) =>
      with_graph_retry(() => send_value_request(message_id)),
    fetch_delta: async (_tenant, _owner, _folder, _link, on_page) => {
      await on_page?.(1, PAGE.length, PAGE);
      return streamed_round();
    },
  };
  limited = new RateLimitedGraphConnector(
    inner as MailboxConnector,
    new DefaultOwnerRateLimiterFactory(EXCHANGE_MAILBOX_RATE_LIMITS),
    throttle,
  );
});

afterEach(() => {
  limited.shutdown();
  throttle.clear();
  vi.useRealTimers();
});

describe('a 429 on one of the concurrent MIME reads of a mailbox', () => {
  it('sends nothing more to the mailbox until the Retry-After has passed, then finishes', async () => {
    const { ctx } = stub_tenant_context();
    const syncing = sync_single_folder(folder_sync_params(ctx, limited));

    await vi.advanceTimersByTimeAsync((RETRY_AFTER_SECONDS - 1) * 1000);
    // Only the reads in flight when the 429 arrived. Three of them finished long ago, and their
    // workers are waiting on the mailbox instead of sending the next message.
    expect(sent).toEqual(['msg-1', 'msg-2', 'msg-3', 'msg-4']);

    await vi.advanceTimersByTimeAsync(5 * 60_000);
    const result = await syncing;

    expect(result.complete).toBe(true);
    expect(result.stored).toBe(PAGE.length);
    expect(result.message_errors).toEqual([]);
    // Every message once, plus the one read Graph throttled.
    expect(sent).toHaveLength(PAGE.length + 1);
    expect(sent.slice(MESSAGE_CAPTURE_CONCURRENCY)).toContain('msg-1');
  });

  it('never has more than four requests to the mailbox in flight', async () => {
    const { ctx } = stub_tenant_context();
    const syncing = sync_single_folder(folder_sync_params(ctx, limited));

    await vi.advanceTimersByTimeAsync(5 * 60_000);
    await syncing;

    expect(peak_in_flight).toBeGreaterThan(1);
    expect(peak_in_flight).toBeLessThanOrEqual(MESSAGE_CAPTURE_CONCURRENCY);
  });
});
