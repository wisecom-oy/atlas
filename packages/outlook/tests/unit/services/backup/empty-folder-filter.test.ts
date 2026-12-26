import { describe, expect, it, vi } from 'vitest';
import { NotFoundError } from '@wisecom/atlas-types';
import { create_mailbox_sync_harness, type MailboxSyncHarness } from './mailbox-sync.fixtures';

const OWNER = 'user@example.com';

/** Asserts that the run saved neither a manifest nor a delta cursor. */
function expect_nothing_stored(harness: MailboxSyncHarness): void {
  expect(harness.mock_manifests.save).not.toHaveBeenCalled();
  expect(harness.mock_cursors.save).not.toHaveBeenCalled();
  expect(harness.mock_context.storage.put).not.toHaveBeenCalled();
}

describe('mailbox backup with a folder filter that names no folder (issue #1213)', () => {
  it('refuses an empty filter before any Graph request, lease or write', async () => {
    const harness = create_mailbox_sync_harness();
    const on_progress = vi.fn();

    const run = harness.service.sync_mailbox('t', OWNER, { folder_filter: [], on_progress });

    await expect(run).rejects.toBeInstanceOf(NotFoundError);
    await expect(run).rejects.toThrow('omit it to back up every folder');
    for (const graph_call of Object.values(harness.mock_connector)) {
      expect(graph_call).not.toHaveBeenCalled();
    }
    expect(harness.leases.requests).toEqual([]);
    expect(on_progress).not.toHaveBeenCalled();
    expect_nothing_stored(harness);
  });

  it.each([[['']], [['  ']], [['/']], [['', ' / ']]])(
    'refuses %j, whose selectors are all blank, without storing a snapshot',
    async (folder_filter) => {
      const harness = create_mailbox_sync_harness();

      const run = harness.service.sync_mailbox('t', OWNER, { folder_filter });

      await expect(run).rejects.toBeInstanceOf(NotFoundError);
      expect(harness.mock_connector.fetch_delta).not.toHaveBeenCalled();
      expect_nothing_stored(harness);
    },
  );

  it.each([[{}], [{ folder_filter: undefined }]])(
    'still backs up every folder for %j',
    async (options) => {
      const harness = create_mailbox_sync_harness();
      vi.mocked(harness.mock_connector.list_mail_folders).mockResolvedValue(
        ['Inbox', 'Archive'].map((name) => ({
          folder_id: name,
          display_name: name,
          folder_path: name,
          total_item_count: 0,
        })),
      );

      const result = await harness.service.sync_mailbox('t', OWNER, options);

      expect(result.summary.total_folder_count).toBe(2);
    },
  );
});
