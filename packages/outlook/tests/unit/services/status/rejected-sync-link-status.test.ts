import 'reflect-metadata';
import { describe, expect, it, vi } from 'vitest';
import type {
  MailboxDeltaCursorRepository,
  MailboxStatusResult,
  MailFolder,
  Manifest,
  ManifestRepository,
} from '@wisecom/atlas-types';
import { latest_readable } from '@wisecom/atlas-types/testing/snapshot-manifests/readable-listing';
import { in_memory_tenant_context } from '@wisecom/atlas-types/testing/tenant-context/in-memory-tenant-context';
import { tenant_factory_for } from '@wisecom/atlas-types/testing/tenant-context/stub-tenant-context-factory';
import { MailboxStatusService } from '@/services/status/mailbox-status.service';
import { create_connector, create_mock_client } from '../../adapters/mailbox-connector.fixtures';

const FINAL_PAGE = { value: [], '@odata.deltaLink': 'https://graph.microsoft.com/delta?token=new' };

const EMPTY_FOLDER: MailFolder = {
  folder_id: 'f1',
  display_name: 'Example Folder',
  folder_path: 'Example Folder',
  total_item_count: 0,
};

const HEAD_MANIFEST: Manifest = {
  id: 'manifest-1',
  tenant_id: 't',
  owner_id: 'user@example.com',
  snapshot_id: 'snap-1',
  created_at: new Date('2026-03-15T12:00:00Z'),
  total_objects: 5,
  total_size_bytes: 1000,
  delta_links: { f1: 'https://graph.microsoft.com/delta?token=saved' },
  id_format: 'immutable',
  entries: [],
};

/**
 * Checks a mailbox with one backed-up folder that is empty now, through the real connector, with
 * Graph giving `answers` to the folder's delta requests in order.
 */
async function status_of_emptied_folder(answers: unknown[]): Promise<MailboxStatusResult> {
  const client = create_mock_client();
  for (const answer of answers) {
    if (answer instanceof Error) client._chain.get.mockRejectedValueOnce(answer);
    else client._chain.get.mockResolvedValueOnce(answer);
  }
  const connector = create_connector(client);
  vi.spyOn(connector, 'mailbox_exists').mockResolvedValue(true);
  vi.spyOn(connector, 'list_mail_folders').mockResolvedValue([EMPTY_FOLDER]);
  const service = new MailboxStatusService(
    tenant_factory_for(in_memory_tenant_context('t').ctx),
    connector,
    {
      find_latest_readable: async () => latest_readable(HEAD_MANIFEST),
      list_snapshot_summaries: async () => ({ summaries: [], unreadable_keys: [] }),
    } as unknown as ManifestRepository,
    { load: async () => undefined } as unknown as MailboxDeltaCursorRepository,
  );
  return service.check_mailbox_status('t', 'user@example.com');
}

describe('outlook status of an emptied folder (issue #1212)', () => {
  it('is not up to date when Graph rejected the saved sync link', async () => {
    const rejected = new Error('SyncStateNotFound: delta token expired');
    const result = await status_of_emptied_folder([rejected, FINAL_PAGE]);

    expect(result.is_up_to_date).toBe(false);
    expect(result.folders[0]).toMatchObject({
      pending_new: 0,
      pending_removed: 0,
      checkpoint_expired: true,
      is_up_to_date: false,
    });
  });

  it('stays up to date when the saved sync link is valid', async () => {
    const result = await status_of_emptied_folder([FINAL_PAGE]);

    expect(result.is_up_to_date).toBe(true);
    expect(result.folders[0]).toMatchObject({ checkpoint_expired: false, is_up_to_date: true });
  });
});
