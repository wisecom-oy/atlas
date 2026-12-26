import 'reflect-metadata';

import { stub_owner_leases } from '@wisecom/atlas-types/testing/stub-owner-leases';
import type { ContactFolderRecord, ContactsConnector, MailboxRef } from '@wisecom/atlas-types';
import {
  contact,
  memory_manifests,
} from '@wisecom/atlas-types/testing/contacts/stub-contacts-ports';
import {
  CONTACTS_MAILBOX,
  CONTACTS_SNAPSHOT,
  contacts_snapshot,
  contacts_target,
  stored_contact,
} from '@wisecom/atlas-types/testing/contacts/stub-contacts-snapshots';
import { stub_tenant_context } from '@wisecom/atlas-types/testing/tenant-context/stub-tenant-context';
import { tenant_factory_for } from '@wisecom/atlas-types/testing/tenant-context/stub-tenant-context-factory';
import { beforeAll, describe, expect, it } from 'vitest';

import { ContactsRestoreService } from '@/services/restore/restore.service';

/**
 * Issue #1083. A restore can write into another mailbox than the one the snapshot was taken of,
 * so every Graph call it makes must name the target. The snapshot of `CONTACTS_MAILBOX` is
 * restored into `TARGET` and each connector call is checked for the mailbox it was addressed to.
 */

const TENANT = 'tenant-1';
const SOURCE: MailboxRef = { tenant_id: TENANT, mailbox_id: CONTACTS_MAILBOX };
const TARGET: MailboxRef = {
  tenant_id: TENANT,
  mailbox_id: '00000000-0000-0000-0000-00000000beef',
};

/** Every write a contacts restore makes, and the target reads it makes to avoid duplicates. */
const TARGET_METHODS = [
  'list_contact_folders',
  'create_contact_folder',
  'list_folder_contacts',
  'create_contact',
  'upload_contact_photo',
  'update_contact',
] as const satisfies readonly (keyof ContactsConnector)[];

/** The reads a backup makes of the source mailbox, which a restore takes from storage instead. */
const SOURCE_READ_METHODS = [
  'fetch_contact_delta',
  'list_contact_ids_with_attachments',
  'fetch_contact_photo',
] as const satisfies readonly (keyof ContactsConnector)[];

/** The default folder and a two-level chain the target lacks, so both levels are created. */
const SOURCE_FOLDERS: ContactFolderRecord[] = [
  { folder_id: 'src-default', display_name: 'Contacts', path: [] },
  { folder_id: 'src-team', display_name: 'Team', path: ['Team'] },
  { folder_id: 'src-team-sub', display_name: 'Sub', path: ['Team', 'Sub'] },
];

/**
 * Restores a snapshot that reaches every write: a contact in the default folder, one in each
 * level of a folder chain the target lacks, and a photo. Returns the target after the restore.
 */
async function restore_into_target() {
  const objects: Record<string, Buffer> = {};
  const entries = [
    stored_contact(objects, 'c1', 'src-default', contact('c1'), Buffer.from('PHOTO')),
    stored_contact(objects, 'c2', 'src-team', contact('c2')),
    stored_contact(objects, 'c3', 'src-team-sub', contact('c3')),
  ];
  const { ctx } = stub_tenant_context(objects);
  const manifests = memory_manifests();
  await manifests.save(ctx, contacts_snapshot(entries, SOURCE_FOLDERS));
  const target = contacts_target();
  const service = new ContactsRestoreService(
    tenant_factory_for(ctx),
    target.connector,
    manifests,
    stub_owner_leases().leases,
  );

  const result = await service.restore_contacts(TENANT, CONTACTS_MAILBOX, {
    snapshot_id: CONTACTS_SNAPSHOT,
    target_mailbox_id: TARGET.mailbox_id,
  });
  expect(result.errors).toEqual([]);
  expect(result.contacts_restored).toBe(3);
  return target;
}

describe('contacts restore into another mailbox (issue #1083)', () => {
  let target: Awaited<ReturnType<typeof restore_into_target>>;

  beforeAll(async () => {
    target = await restore_into_target();
  });

  it.each(TARGET_METHODS)('sends %s to the target mailbox', (method) => {
    const mailboxes = target.mailboxes
      .filter((call) => call.method === method)
      .map((call) => call.mailbox);

    expect(mailboxes.length).toBeGreaterThan(0);
    expect(mailboxes).toEqual(mailboxes.map(() => TARGET));
  });

  it('creates the missing folder chain in the target parent first', () => {
    expect(target.created_folders).toEqual([
      { parent: 'f-default', name: 'Team' },
      { parent: 'f-new-1', name: 'Sub' },
    ]);
    expect(target.photos.map((photo) => photo.contact_id)).toEqual(['new-1']);
  });

  it('reads the snapshot from storage, never from the source mailbox', () => {
    const methods = target.mailboxes.map((call) => call.method);

    expect(methods.filter((method) => SOURCE_READ_METHODS.includes(method as never))).toEqual([]);
    expect(target.mailboxes.map((call) => call.mailbox)).not.toContainEqual(SOURCE);
  });
});
