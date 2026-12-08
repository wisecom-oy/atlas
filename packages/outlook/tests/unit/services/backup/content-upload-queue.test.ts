import { describe, expect, it, vi } from 'vitest';
import type { MailboxConnector } from '@wisecom/atlas-types';
import { stub_tenant_context } from '@wisecom/atlas-types/testing/tenant-context/stub-tenant-context';
import { run_one_upload_per_key } from '@/services/backup/content-upload-queue';
import { sync_single_folder } from '@/services/backup/folder-sync-executor';
import {
  deferred,
  folder_sync_params,
  page_message,
  settle_pending_work,
  streamed_round,
} from './concurrent-capture.fixtures';

/**
 * Issue #796. Messages captured together can hold identical content, which resolves to one
 * content-addressed key. Both saw the key absent and both uploaded it: a redundant object version
 * that a versioned or Object Lock bucket keeps, counted as two stored messages.
 */

describe('run_one_upload_per_key', () => {
  it('runs the second task for a key only after the first has settled', async () => {
    const storage = {};
    const first = deferred<string>();
    const second = vi.fn(async () => 'second');

    const first_run = run_one_upload_per_key(storage, 'data/o/key', () => first.promise);
    const second_run = run_one_upload_per_key(storage, 'data/o/key', second);
    await settle_pending_work();
    expect(second).not.toHaveBeenCalled();

    first.resolve('first');
    await expect(first_run).resolves.toBe('first');
    await expect(second_run).resolves.toBe('second');
  });

  it('does not make tasks for different keys, or for another storage, wait', async () => {
    const storage = {};
    const held = deferred<string>();
    const held_run = run_one_upload_per_key(storage, 'data/o/key', () => held.promise);

    await expect(run_one_upload_per_key(storage, 'data/o/other', async () => 1)).resolves.toBe(1);
    await expect(run_one_upload_per_key({}, 'data/o/key', async () => 2)).resolves.toBe(2);

    held.resolve('held');
    await held_run;
  });

  it('still runs a task queued behind one that failed, and rejects only the failed one', async () => {
    const storage = {};
    const failure = new Error('storage refused the write');
    const first = deferred<string>();

    const first_run = run_one_upload_per_key(storage, 'data/o/key', () => first.promise);
    const second_run = run_one_upload_per_key(storage, 'data/o/key', async () => 'second');
    first.reject(failure);

    await expect(first_run).rejects.toBe(failure);
    await expect(second_run).resolves.toBe('second');
  });
});

describe('a page holding two messages with identical content', () => {
  it('uploads the content once and counts the second message as deduplicated', async () => {
    const { ctx, objects } = stub_tenant_context();
    const put = vi.spyOn(ctx.storage, 'put');
    const same_mime = Buffer.from('Subject: Copy\r\n\r\nthe same bytes\r\n');
    const page = [page_message('msg-1'), page_message('msg-2')];
    const connector: Partial<MailboxConnector> = {
      fetch_mime: async () => same_mime,
      fetch_delta: async (_tenant, _owner, _folder, _link, on_page) => {
        await on_page?.(1, page.length, page);
        return streamed_round();
      },
    };

    const result = await sync_single_folder(folder_sync_params(ctx, connector));

    expect(put).toHaveBeenCalledTimes(1);
    expect(Object.keys(objects)).toHaveLength(1);
    expect(result.stored).toBe(1);
    expect(result.deduplicated).toBe(1);
    expect(result.entries.map((entry) => entry.object_id)).toEqual(['msg-1', 'msg-2']);
    expect(result.entries[0]!.storage_key).toBe(result.entries[1]!.storage_key);
  });
});
