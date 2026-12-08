import { describe, expect, it, vi } from 'vitest';
import { StorageFullError } from '@wisecom/atlas-types';
import type { DeltaPageCallback, MailboxConnector, MailMessage } from '@wisecom/atlas-types';
import { stub_tenant_context } from '@wisecom/atlas-types/testing/tenant-context/stub-tenant-context';
import { sync_single_folder } from '@/services/backup/folder-sync-executor';
import {
  deferred,
  folder_sync_params,
  mime_of,
  page_message,
  settle_pending_work,
  streamed_round,
  type Deferred,
} from './concurrent-capture.fixtures';

/**
 * Issue #796. A folder's delta pages were read and stored strictly in turn, so Graph sat idle
 * while a page was stored. The next page is now read while the page before it is stored. Pages are
 * still stored one at a time, and the folder is complete only once the last one is stored.
 */

const PAGE_1 = [page_message('msg-1'), page_message('msg-2')];
const PAGE_2 = [page_message('msg-3')];

/** What the connector and the storage were asked to do, in the order it happened. */
type Events = string[];

/** MIME reads that record themselves and wait for the test to release them. */
function recorded_reads(events: Events): {
  readonly fetch_mime: NonNullable<MailboxConnector['fetch_mime']>;
  release(message_id: string): void;
} {
  const reads = new Map<string, Deferred<Buffer>>();
  return {
    fetch_mime: (_tenant, _owner, message_id) => {
      events.push(`read ${message_id}`);
      const read = deferred<Buffer>();
      reads.set(message_id, read);
      return read.promise;
    },
    release: (message_id) => reads.get(message_id)!.resolve(mime_of(message_id)),
  };
}

/** A tenant context that records each stored message by the id in its metadata. */
function recording_context(events: Events): ReturnType<typeof stub_tenant_context>['ctx'] {
  const { ctx } = stub_tenant_context();
  const put = ctx.storage.put.bind(ctx.storage);
  ctx.storage.put = vi.fn(async (key: string, data: Buffer, metadata?: Record<string, string>) => {
    events.push(`stored ${metadata?.['x-message-id'] ?? key}`);
    await put(key, data, metadata);
  });
  return ctx;
}

/** Hands `pages` over as the Graph adapter does: one at a time, the next only after on_page returns. */
function streaming(
  events: Events,
  pages: MailMessage[][],
  between_pages: () => Promise<void> = async () => undefined,
): MailboxConnector['fetch_delta'] {
  return async (_tenant, _owner, _folder, _link, on_page?: DeltaPageCallback) => {
    let handed_over = 0;
    for (const [index, page] of pages.entries()) {
      events.push(`page ${index + 1} read`);
      handed_over += page.length;
      const keep_going = await on_page?.(index + 1, handed_over, page);
      if (keep_going === false) break;
      await between_pages();
    }
    return streamed_round();
  };
}

describe('reading the next delta page while a page is stored (issue #796)', () => {
  it('reads page 2 before page 1 is stored, and stores page 2 only after it', async () => {
    const events: Events = [];
    const reads = recorded_reads(events);
    const syncing = sync_single_folder(
      folder_sync_params(recording_context(events), {
        fetch_mime: reads.fetch_mime,
        fetch_delta: streaming(events, [PAGE_1, PAGE_2]),
      }),
    );
    await settle_pending_work();

    expect(events).toEqual(['page 1 read', 'read msg-1', 'read msg-2', 'page 2 read']);

    reads.release('msg-1');
    await settle_pending_work();
    expect(events).not.toContain('read msg-3');

    reads.release('msg-2');
    await settle_pending_work();
    expect(events.slice(4)).toEqual(['stored msg-1', 'stored msg-2', 'read msg-3']);

    reads.release('msg-3');
    const result = await syncing;
    expect(result.complete).toBe(true);
    expect(result.entries.map((entry) => entry.object_id)).toEqual(['msg-1', 'msg-2', 'msg-3']);
  });

  it('does not finish the folder until its last page is stored', async () => {
    const events: Events = [];
    const reads = recorded_reads(events);
    let finished = false;
    const syncing = sync_single_folder(
      folder_sync_params(recording_context(events), {
        fetch_mime: reads.fetch_mime,
        fetch_delta: streaming(events, [PAGE_2]),
      }),
    ).finally(() => (finished = true));
    await settle_pending_work();

    // The connector has returned the round with its delta link; the page is still in flight.
    expect(finished).toBe(false);

    reads.release('msg-3');
    const result = await syncing;
    expect(result.delta_link).toBe('https://delta/next');
    expect(result.stored).toBe(1);
  });

  it('leaves the folder incomplete when a stop arrives while the next page is being read', async () => {
    const events: Events = [];
    const reads = recorded_reads(events);
    let interrupted = false;
    const syncing = sync_single_folder(
      folder_sync_params(
        recording_context(events),
        { fetch_mime: reads.fetch_mime, fetch_delta: streaming(events, [PAGE_1, PAGE_2]) },
        { is_interrupted: () => interrupted },
      ),
    );
    await settle_pending_work();

    interrupted = true;
    reads.release('msg-1');
    reads.release('msg-2');

    const result = await syncing;
    // Page 1 was in flight and finished; page 2 had been read but is never stored.
    expect(result.entries.map((entry) => entry.object_id)).toEqual(['msg-1', 'msg-2']);
    expect(events).not.toContain('read msg-3');
    expect(result.complete).toBe(false);
  });

  it('fails the folder on a page read error only once the page being stored has settled', async () => {
    const events: Events = [];
    const reads = recorded_reads(events);
    const read_failure = new Error('Graph answered 500 for the next page');
    let settled = false;
    const outcome = sync_single_folder(
      folder_sync_params(recording_context(events), {
        fetch_mime: reads.fetch_mime,
        fetch_delta: streaming(events, [PAGE_1, PAGE_2], () => Promise.reject(read_failure)),
      }),
    )
      .catch((err: unknown) => err)
      .finally(() => (settled = true));
    await settle_pending_work();

    expect(settled).toBe(false);

    reads.release('msg-1');
    reads.release('msg-2');
    expect(await outcome).toBe(read_failure);
    expect(events.slice(-2)).toEqual(['stored msg-1', 'stored msg-2']);
  });

  it('reports a full storage from the page being stored over the page read error', async () => {
    const events: Events = [];
    const reads = recorded_reads(events);
    const ctx = recording_context(events);
    const full = new StorageFullError();
    ctx.storage.put = vi.fn().mockRejectedValue(full);
    const outcome = sync_single_folder(
      folder_sync_params(ctx, {
        fetch_mime: reads.fetch_mime,
        fetch_delta: streaming(events, [PAGE_1, PAGE_2], () =>
          Promise.reject(new Error('Graph answered 500 for the next page')),
        ),
      }),
    ).catch((err: unknown) => err);
    await settle_pending_work();

    reads.release('msg-1');
    reads.release('msg-2');

    expect(await outcome).toBe(full);
  });

  it('fails the folder with the failure of a page that could not be stored', async () => {
    const events: Events = [];
    const reads = recorded_reads(events);
    const ctx = recording_context(events);
    const refused = new Error('storage refused the write');
    ctx.storage.put = vi.fn().mockRejectedValue(refused);
    const outcome = sync_single_folder(
      folder_sync_params(ctx, {
        fetch_mime: reads.fetch_mime,
        fetch_delta: streaming(events, [PAGE_1, PAGE_2]),
      }),
    ).catch((err: unknown) => err);
    await settle_pending_work();

    reads.release('msg-1');
    reads.release('msg-2');

    expect(await outcome).toBe(refused);
    expect(events).not.toContain('read msg-3');
  });
});
