import { describe, it, expect, vi } from 'vitest';
import type { RestoreConnector } from '@wisecom/atlas-types';
import { ensure_subfolder } from '@/services/restore/folder-restore-planner';

function make_restore_connector(): RestoreConnector {
  let counter = 0;
  return {
    create_mail_folder: vi.fn(async (_t, _o, display_name: string, parent_folder_id?: string) => ({
      folder_id: `new-${++counter}`,
      display_name,
      folder_path: display_name,
      parent_folder_id,
      total_item_count: 0,
    })),
    create_message: vi.fn(),
    add_attachment: vi.fn(),
    create_upload_session: vi.fn(),
    upload_attachment_chunk: vi.fn(),
    count_folder_messages: vi.fn(),
    list_folder_messages: vi.fn(),
  } as unknown as RestoreConnector;
}

describe('ensure_subfolder', () => {
  it('recreates the source nesting under the restore root', async () => {
    const connector = make_restore_connector();
    const folder_map = new Map([['orig', 'Inbox/Projects/2026']]);

    const target = await ensure_subfolder(
      {
        restore_connector: connector,
        tenant_id: 't',
        target_mailbox: 'user@test.com',
        root: { folder_id: 'root' },
        folder_map: folder_map,
        created_folders: new Map(),
      },
      'orig',
    );

    const calls = vi.mocked(connector.create_mail_folder).mock.calls;
    expect(calls.map((c) => [c[2], c[3]])).toEqual([
      ['Inbox', 'root'],
      ['Projects', 'new-1'],
      ['2026', 'new-2'],
    ]);
    expect(target).toBe('new-3');
  });

  it('creates a shared parent only once across sibling folders', async () => {
    const connector = make_restore_connector();
    const folder_map = new Map([
      ['a', 'Inbox/Projects/2025'],
      ['b', 'Inbox/Projects/2026'],
    ]);
    const created = new Map<string, string>();

    await ensure_subfolder(
      {
        restore_connector: connector,
        tenant_id: 't',
        target_mailbox: 'user@test.com',
        root: { folder_id: 'root' },
        folder_map: folder_map,
        created_folders: created,
      },
      'a',
    );
    await ensure_subfolder(
      {
        restore_connector: connector,
        tenant_id: 't',
        target_mailbox: 'user@test.com',
        root: { folder_id: 'root' },
        folder_map: folder_map,
        created_folders: created,
      },
      'b',
    );

    const names = vi.mocked(connector.create_mail_folder).mock.calls.map((c) => c[2]);
    expect(names).toEqual(['Inbox', 'Projects', '2025', '2026']);
  });

  it('reuses the cached target for a folder already restored', async () => {
    const connector = make_restore_connector();
    const folder_map = new Map([['orig', 'Inbox']]);
    const created = new Map<string, string>();

    const first = await ensure_subfolder(
      {
        restore_connector: connector,
        tenant_id: 't',
        target_mailbox: 'user@test.com',
        root: { folder_id: 'root' },
        folder_map: folder_map,
        created_folders: created,
      },
      'orig',
    );
    const second = await ensure_subfolder(
      {
        restore_connector: connector,
        tenant_id: 't',
        target_mailbox: 'user@test.com',
        root: { folder_id: 'root' },
        folder_map: folder_map,
        created_folders: created,
      },
      'orig',
    );

    expect(second).toBe(first);
    expect(connector.create_mail_folder).toHaveBeenCalledTimes(1);
  });

  it('falls back to a single Unknown folder when the path is missing', async () => {
    const connector = make_restore_connector();

    await ensure_subfolder(
      {
        restore_connector: connector,
        tenant_id: 't',
        target_mailbox: 'user@test.com',
        root: { folder_id: 'root' },
        folder_map: new Map(),
        created_folders: new Map(),
      },
      'gone',
    );

    expect(vi.mocked(connector.create_mail_folder).mock.calls.map((c) => c[2])).toEqual([
      'Unknown',
    ]);
  });
});

describe('ensure_subfolder for Drafts', () => {
  it('recreates a Drafts folder under the restore root', async () => {
    const connector = make_restore_connector();
    const folder_map = new Map([['f-drafts', 'Drafts']]);

    await ensure_subfolder(
      {
        restore_connector: connector,
        tenant_id: 't',
        target_mailbox: 'user@test.com',
        root: { folder_id: 'root' },
        folder_map: folder_map,
        created_folders: new Map(),
      },
      'f-drafts',
    );

    expect(vi.mocked(connector.create_mail_folder).mock.calls.map((c) => c[2])).toEqual(['Drafts']);
  });
});
