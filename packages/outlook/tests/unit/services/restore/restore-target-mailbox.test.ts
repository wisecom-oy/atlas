/**
 * Issue #1083. A restore can write into another mailbox than the one it read the snapshot of, so
 * every restore write must name the target mailbox. These tests restore from `user@test.com` into
 * `other@test.com` and pin the mailbox of each write on the restore connector.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { MailboxRef, MailFolder, ManifestEntry, RestoreConnector } from '@wisecom/atlas-types';
import {
  make_restore_entry as make_entry,
  make_restore_harness,
  make_restore_manifest as make_manifest,
  make_stored_message,
  STORED_PAYLOAD_CHECKSUM,
  type RestoreHarness,
} from './restore.service.fixtures';
import { build_stored_mime, MIME_ENTRY } from './mime-entry.fixtures';

const SOURCE: MailboxRef = { tenant_id: 'test-tenant', mailbox_id: 'user@test.com' };
const TARGET: MailboxRef = { tenant_id: 'test-tenant', mailbox_id: 'other@test.com' };

/** Every restore connector method that is scoped to a mailbox. */
const MAILBOX_SCOPED_METHODS = [
  'create_mail_folder',
  'find_child_mail_folder',
  'find_well_known_folder_role',
  'create_message',
  'add_attachment',
  'create_upload_session',
  'count_folder_messages',
  'list_folder_messages',
] as const satisfies readonly (keyof RestoreConnector)[];

/** The mailbox each call to the restore connector named, in no particular order. */
function restore_call_mailboxes(restore: RestoreConnector): unknown[] {
  return MAILBOX_SCOPED_METHODS.flatMap((method) =>
    vi.mocked(restore[method]).mock.calls.map((call) => call[0]),
  );
}

/** The mailboxes one restore connector method was called with. */
function mailboxes_of(restore: RestoreConnector, method: (typeof MAILBOX_SCOPED_METHODS)[number]) {
  return vi.mocked(restore[method]).mock.calls.map((call) => call[0]);
}

function folder(folder_id: string, display_name: string): MailFolder {
  return { folder_id, display_name, folder_path: display_name, total_item_count: 0 };
}

/** A JSON entry whose one attachment is stored beside it, as backups before MIME stored it. */
function entry_with_attachment(id: string, folder_id: string): ManifestEntry {
  return {
    ...make_entry(id, folder_id),
    attachments: [
      {
        attachment_id: `${id}-att`,
        name: 'report.csv',
        content_type: 'text/csv',
        size_bytes: 10,
        storage_key: `attachments/user/${id}`,
        checksum: STORED_PAYLOAD_CHECKSUM,
        is_inline: false,
      },
    ],
  };
}

describe('Outlook restore into another mailbox (issue #1083)', () => {
  let harness: RestoreHarness;

  beforeEach(() => {
    harness = make_restore_harness();
    const manifest = make_manifest([
      entry_with_attachment('msg-1', 'f1'),
      make_entry('msg-2', 'f2'),
      { ...MIME_ENTRY, folder_id: 'f2' },
    ]);
    vi.mocked(harness.mock_manifests.find_by_snapshot).mockResolvedValue(manifest);
    vi.mocked(harness.mock_manifests.list_by_owner).mockResolvedValue([manifest]);
    vi.mocked(harness.mock_context.storage.get).mockImplementation(async (key: string) =>
      key === MIME_ENTRY.storage_key
        ? Buffer.concat([Buffer.from('E'), build_stored_mime()])
        : make_stored_message('f1'),
    );
    vi.mocked(harness.mock_restore.create_mail_folder).mockImplementation(async (_mailbox, name) =>
      folder(`new-${name}`, name),
    );
  });

  /** Restores the whole mailbox from the source into the target. */
  async function restore_into_target(destination?: string): Promise<void> {
    const result = await harness.service.restore_mailbox('test-tenant', SOURCE.mailbox_id, {
      target_mailbox: TARGET.mailbox_id,
      ...(destination === undefined ? {} : { destination }),
    });
    expect(result.errors).toEqual([]);
  }

  it('creates the restore root and the source folders in the target mailbox', async () => {
    await restore_into_target();

    const created = mailboxes_of(harness.mock_restore, 'create_mail_folder');
    // The Restore-<timestamp> root, then Inbox and Sent beneath it.
    expect(created).toEqual([TARGET, TARGET, TARGET]);
  });

  it('creates every message in the target mailbox', async () => {
    await restore_into_target();

    expect(mailboxes_of(harness.mock_restore, 'create_message')).toEqual([TARGET, TARGET, TARGET]);
  });

  it('uploads a stored attachment and a MIME attachment to messages in the target mailbox', async () => {
    await restore_into_target();

    const add_attachment = vi.mocked(harness.mock_restore.add_attachment);
    expect(add_attachment).toHaveBeenCalledTimes(2);
    expect(add_attachment).toHaveBeenCalledWith(
      TARGET,
      'new-msg-id',
      expect.objectContaining({ name: 'report.csv' }),
    );
    expect(add_attachment).toHaveBeenCalledWith(
      TARGET,
      'new-msg-id',
      expect.objectContaining({ name: 'q1.csv' }),
    );
  });

  it('looks up, checks and creates a chosen destination in the target mailbox', async () => {
    vi.mocked(harness.mock_restore.find_child_mail_folder).mockImplementation(
      async (_mailbox, name, parent) =>
        parent === undefined && name === 'Recovered' ? folder('rec', 'Recovered') : undefined,
    );

    await restore_into_target('Recovered/2026');

    expect(mailboxes_of(harness.mock_restore, 'find_child_mail_folder')).toEqual([TARGET, TARGET]);
    expect(mailboxes_of(harness.mock_restore, 'find_well_known_folder_role')).toEqual([TARGET]);
    expect(mailboxes_of(harness.mock_restore, 'create_mail_folder')).toEqual([
      TARGET,
      TARGET,
      TARGET,
    ]);
  });

  it('restores a single message of a snapshot into the target mailbox', async () => {
    const result = await harness.service.restore_snapshot('test-tenant', 'snap-1', {
      message_ref: 'msg-1',
      target_mailbox: TARGET.mailbox_id,
    });

    expect(result.restored_count).toBe(1);
    expect(mailboxes_of(harness.mock_restore, 'create_mail_folder')).toEqual([TARGET, TARGET]);
    expect(mailboxes_of(harness.mock_restore, 'create_message')).toEqual([TARGET]);
    expect(mailboxes_of(harness.mock_restore, 'add_attachment')).toEqual([TARGET]);
  });

  it.each([
    ['a mailbox', () => restore_into_target()],
    [
      'a snapshot',
      () =>
        harness.service.restore_snapshot('test-tenant', 'snap-1', {
          target_mailbox: TARGET.mailbox_id,
        }),
    ],
    [
      'a single message',
      () =>
        harness.service.restore_snapshot('test-tenant', 'snap-1', {
          message_ref: 'msg-1',
          target_mailbox: TARGET.mailbox_id,
        }),
    ],
  ])('checks the target exists and reads folder names from the source for %s', async (_l, run) => {
    await run();

    expect(vi.mocked(harness.mock_connector.mailbox_exists).mock.calls).toEqual([[TARGET]]);
    expect(harness.mock_connector.list_mail_folders).toHaveBeenCalledWith(SOURCE);
    expect(harness.mock_connector.list_mail_folders).not.toHaveBeenCalledWith(TARGET);
  });

  it('sends no restore connector call to the source mailbox', async () => {
    await restore_into_target('Recovered');

    const mailboxes = restore_call_mailboxes(harness.mock_restore);
    expect(mailboxes.length).toBeGreaterThan(0);
    expect(mailboxes).toEqual(mailboxes.map(() => TARGET));
  });
});
