import { describe, expect, it, vi, type Mock } from 'vitest';
import { AuthError, StorageFullError } from '@wisecom/atlas-types';
import type { MailboxConnector, MailMessage } from '@wisecom/atlas-types';
import { stub_tenant_context } from '@wisecom/atlas-types/testing/tenant-context/stub-tenant-context';
import {
  capture_page_messages,
  MESSAGE_CAPTURE_CONCURRENCY,
  type PageCapture,
} from '@/services/backup/message-page-capture';
import type { MessageCaptureScope } from '@/services/backup/mailbox-sync-run';
import {
  deferred,
  mime_of,
  page_messages,
  settle_pending_work,
  type Deferred,
} from './concurrent-capture.fixtures';

/**
 * Issue #796. A page's messages were captured one after another, so a mailbox never had more than
 * one `/$value` read in flight. They are now captured with up to four in flight, the limit Exchange
 * Online sets per app and mailbox.
 */

/** MIME reads the test settles by hand, so it decides which finish and in what order. */
interface HeldReads {
  readonly fetch_mime: Mock<NonNullable<MailboxConnector['fetch_mime']>>;
  readonly started: string[];
  release(message_id: string): void;
  fail(message_id: string, err: Error): void;
}

function held_reads(): HeldReads {
  const reads = new Map<string, Deferred<Buffer>>();
  const started: string[] = [];
  const fetch_mime = vi.fn<NonNullable<MailboxConnector['fetch_mime']>>(
    (_tenant, _owner, message_id) => {
      const read = deferred<Buffer>();
      reads.set(message_id, read);
      started.push(message_id);
      return read.promise;
    },
  );
  return {
    fetch_mime,
    started,
    release: (message_id) => reads.get(message_id)!.resolve(mime_of(message_id)),
    fail: (message_id, err) => reads.get(message_id)!.reject(err),
  };
}

function scope_with(connector: Partial<MailboxConnector>): MessageCaptureScope {
  return {
    ctx: stub_tenant_context().ctx,
    connector: connector as MailboxConnector,
    tenant_id: 'tenant-1',
    owner_id: 'owner-1',
  };
}

function capture(
  scope: MessageCaptureScope,
  messages: MailMessage[],
  is_interrupted: () => boolean = () => false,
): Promise<PageCapture> {
  return capture_page_messages(scope, messages, {
    is_interrupted,
    on_captured: () => undefined,
  });
}

function captured_ids(page: PageCapture): string[] {
  return page.captures.map((entry) => entry.manifest_entry.object_id);
}

describe('capture_page_messages', () => {
  it('keeps four messages in flight and starts the next as one finishes', async () => {
    const reads = held_reads();
    const capturing = capture(scope_with({ fetch_mime: reads.fetch_mime }), page_messages(10));

    await settle_pending_work();
    expect(MESSAGE_CAPTURE_CONCURRENCY).toBe(4);
    expect(reads.started).toEqual(['msg-1', 'msg-2', 'msg-3', 'msg-4']);

    reads.release('msg-2');
    await settle_pending_work();
    expect(reads.started).toEqual(['msg-1', 'msg-2', 'msg-3', 'msg-4', 'msg-5']);

    for (let next = 0; next < 10; next++) {
      for (const message_id of reads.started.slice()) reads.release(message_id);
      await settle_pending_work();
    }
    expect(captured_ids(await capturing)).toHaveLength(10);
  });

  it('returns the captures in page order, whatever order they finished in', async () => {
    const reads = held_reads();
    const capturing = capture(scope_with({ fetch_mime: reads.fetch_mime }), page_messages(3));
    await settle_pending_work();

    for (const message_id of ['msg-3', 'msg-1', 'msg-2']) {
      reads.release(message_id);
      await settle_pending_work();
    }

    const page = await capturing;
    expect(captured_ids(page)).toEqual(['msg-1', 'msg-2', 'msg-3']);
    expect(page.interrupted).toBe(false);
  });

  it('stops taking messages on an interrupt and lets those in flight finish', async () => {
    const reads = held_reads();
    let interrupted = false;
    const capturing = capture(
      scope_with({ fetch_mime: reads.fetch_mime }),
      page_messages(10),
      () => interrupted,
    );
    await settle_pending_work();

    interrupted = true;
    for (const message_id of ['msg-4', 'msg-3', 'msg-2', 'msg-1']) {
      reads.release(message_id);
      await settle_pending_work();
    }

    const page = await capturing;
    expect(page.interrupted).toBe(true);
    // The first four with none missing between them, so the next run resumes after them.
    expect(captured_ids(page)).toEqual(['msg-1', 'msg-2', 'msg-3', 'msg-4']);
    expect(reads.fetch_mime).toHaveBeenCalledTimes(4);
  });

  it('is not interrupted when every message was already in flight', async () => {
    const reads = held_reads();
    let interrupted = false;
    const capturing = capture(
      scope_with({ fetch_mime: reads.fetch_mime }),
      page_messages(3),
      () => interrupted,
    );
    await settle_pending_work();

    interrupted = true;
    for (const message_id of ['msg-1', 'msg-2', 'msg-3']) reads.release(message_id);

    const page = await capturing;
    expect(page.interrupted).toBe(false);
    expect(captured_ids(page)).toEqual(['msg-1', 'msg-2', 'msg-3']);
  });

  it('rejects on lost access only once the reads in flight have settled, and starts no other', async () => {
    const reads = held_reads();
    const denied = new AuthError('403 from Graph');
    let settled = false;
    const capturing = capture(scope_with({ fetch_mime: reads.fetch_mime }), page_messages(10));
    const outcome = capturing.catch((err: unknown) => err).finally(() => (settled = true));
    await settle_pending_work();

    reads.fail('msg-1', denied);
    await settle_pending_work();
    expect(settled).toBe(false);

    for (const message_id of ['msg-2', 'msg-3', 'msg-4']) reads.release(message_id);

    expect(await outcome).toBe(denied);
    expect(reads.fetch_mime).toHaveBeenCalledTimes(4);
  });

  it('rejects with a full storage even when another failure landed first', async () => {
    const reads = held_reads();
    const scope = scope_with({ fetch_mime: reads.fetch_mime });
    const full = new StorageFullError();
    scope.ctx.storage.put = vi.fn().mockRejectedValue(full);
    const outcome = capture(scope, page_messages(2)).catch((err: unknown) => err);
    await settle_pending_work();

    reads.fail('msg-1', new AuthError('403 from Graph'));
    await settle_pending_work();
    reads.release('msg-2');

    expect(await outcome).toBe(full);
  });
});
