/**
 * Issue #1011: `contact_ids` restores the listed contacts of a snapshot instead of the whole
 * snapshot, and maps or creates only the folders that hold one of them, with their parents.
 */
import { stub_owner_leases } from '@wisecom/atlas-types/testing/stub-owner-leases';
import 'reflect-metadata';

import { describe, expect, it, vi } from 'vitest';
import { NotFoundError } from '@wisecom/atlas-types';
import type { ContactFolderRecord, ContactsRestoreOptions } from '@wisecom/atlas-types';
import {
  contact,
  memory_manifests,
} from '@wisecom/atlas-types/testing/contacts/stub-contacts-ports';
import { tenant_factory_for } from '@wisecom/atlas-types/testing/tenant-context/stub-tenant-context-factory';
import {
  CONTACTS_MAILBOX,
  CONTACTS_SNAPSHOT,
  contacts_snapshot,
  contacts_target,
  type ContactsTarget,
  stored_contact,
} from '@wisecom/atlas-types/testing/contacts/stub-contacts-snapshots';
import { stub_tenant_context } from '@wisecom/atlas-types/testing/tenant-context/stub-tenant-context';

import { ContactsRestoreService } from '@/services/restore/restore.service';

/** The default folder, `Team` with its child `Team/Sub`, and `Archive`, none but the default in the target. */
const FOLDERS: ContactFolderRecord[] = [
  { folder_id: 'src-default', display_name: 'Contacts', path: [] },
  { folder_id: 'src-team', display_name: 'Team', path: ['Team'] },
  { folder_id: 'src-sub', display_name: 'Sub', path: ['Team', 'Sub'] },
  { folder_id: 'src-archive', display_name: 'Archive', path: ['Archive'] },
];

/** The same person twice, under two contact ids. */
const SAME_PERSON = {
  displayName: 'Same Person',
  emailAddresses: [{ address: 'same.person@example.com' }],
};

/** Saves a five-contact snapshot over four folders and restores it into `target`. */
async function restore_into(target: ContactsTarget, options: Partial<ContactsRestoreOptions> = {}) {
  const objects: Record<string, Buffer> = {};
  const entries = [
    stored_contact(objects, 'c1', 'src-default', contact('c1')),
    stored_contact(objects, 'c2', 'src-default', contact('c2')),
    stored_contact(objects, 't1', 'src-team', contact('t1')),
    stored_contact(objects, 's1', 'src-sub', contact('s1')),
    stored_contact(objects, 'a1', 'src-archive', contact('a1')),
  ];
  const { ctx } = stub_tenant_context(objects);
  const manifests = memory_manifests();
  await manifests.save(ctx, contacts_snapshot(entries, FOLDERS));
  const service = new ContactsRestoreService(
    tenant_factory_for(ctx),
    target.connector,
    manifests,
    stub_owner_leases().leases,
  );
  return service.restore_contacts('tenant-1', CONTACTS_MAILBOX, {
    snapshot_id: CONTACTS_SNAPSHOT,
    ...options,
  });
}

describe('contacts restore of selected contacts (issue #1011)', () => {
  it('creates exactly the selected contact and no other', async () => {
    const target = contacts_target();

    const result = await restore_into(target, { contact_ids: ['c2'] });

    expect(target.created.map((c) => c.payload['displayName'])).toEqual(['Contact c2']);
    expect(result.contacts_restored + result.contacts_skipped).toBe(1);
    expect(target.created_folders).toEqual([]);
    expect(result.unmatched_contact_ids).toBeUndefined();
    expect(result.errors).toEqual([]);
  });

  it('skips a selected contact the target already holds and writes nothing', async () => {
    const target = contacts_target([contact('c2')]);

    const result = await restore_into(target, { contact_ids: ['c2'] });

    expect(result.contacts_skipped).toBe(1);
    expect(result.contacts_restored).toBe(0);
    expect(target.created).toEqual([]);
    expect(target.created_folders).toEqual([]);
    expect(target.photos).toEqual([]);
  });

  it('creates only the folders that hold a selected contact, parents first', async () => {
    const target = contacts_target();

    const result = await restore_into(target, { contact_ids: ['s1'] });

    expect(target.created_folders).toEqual([
      { parent: 'f-default', name: 'Team' },
      { parent: 'f-new-1', name: 'Sub' },
    ]);
    expect(result.folders_created).toBe(2);
    expect(target.created.map((c) => c.folder_id)).toEqual(['f-new-2']);
  });

  it('restores the matched IDs and reports the others as unmatched', async () => {
    const target = contacts_target();

    const result = await restore_into(target, { contact_ids: ['missing-1', 't1'] });

    expect(result.contacts_restored).toBe(1);
    expect(result.unmatched_contact_ids).toEqual(['missing-1']);
    expect(target.created_folders).toEqual([{ parent: 'f-default', name: 'Team' }]);
  });

  it('rejects before any Graph request when no ID matches', async () => {
    const target = contacts_target();
    const list_folders = vi.spyOn(target.connector, 'list_contact_folders');
    const list_contacts = vi.spyOn(target.connector, 'list_folder_contacts');

    await expect(restore_into(target, { contact_ids: ['missing-1'] })).rejects.toThrow(
      new NotFoundError('No contact in the snapshot matches "missing-1"'),
    );
    expect(list_folders).not.toHaveBeenCalled();
    expect(list_contacts).not.toHaveBeenCalled();
    expect(target.created).toEqual([]);
  });

  it('rejects an empty list instead of restoring the whole snapshot', async () => {
    const target = contacts_target();
    const list_folders = vi.spyOn(target.connector, 'list_contact_folders');

    await expect(restore_into(target, { contact_ids: [] })).rejects.toBeInstanceOf(NotFoundError);
    expect(list_folders).not.toHaveBeenCalled();
    expect(target.created).toEqual([]);
  });

  it('restores the whole snapshot and creates every missing folder when no IDs are given', async () => {
    const target = contacts_target();

    const result = await restore_into(target);

    expect(result.contacts_restored).toBe(5);
    expect(target.created_folders.map((f) => f.name)).toEqual(['Team', 'Archive', 'Sub']);
    expect(result.folders_created).toBe(3);
    expect(result.unmatched_contact_ids).toBeUndefined();
  });
});

describe('contacts restore of selected contacts: duplicate detection', () => {
  /** Restores `selected` from a snapshot holding the same person as `c1` and `c2`. */
  async function restore_same_person(target: ContactsTarget, selected: string[]) {
    const objects: Record<string, Buffer> = {};
    const entries = [
      stored_contact(objects, 'c1', 'src-default', { id: 'c1', ...SAME_PERSON }),
      stored_contact(objects, 'c2', 'src-default', { id: 'c2', ...SAME_PERSON }),
    ];
    const { ctx } = stub_tenant_context(objects);
    const manifests = memory_manifests();
    await manifests.save(ctx, contacts_snapshot(entries, FOLDERS));
    const service = new ContactsRestoreService(
      tenant_factory_for(ctx),
      target.connector,
      manifests,
      stub_owner_leases().leases,
    );
    return service.restore_contacts('tenant-1', CONTACTS_MAILBOX, {
      snapshot_id: CONTACTS_SNAPSHOT,
      contact_ids: selected,
    });
  }

  it('never takes an unselected original the snapshot holds as a copy of the selected contact', async () => {
    // `c2` is still in the target. It is a snapshot contact, matched by id only, so it does not
    // stand in for `c1` although the two share a name and an address.
    const target = contacts_target([{ id: 'c2', ...SAME_PERSON }]);

    const result = await restore_same_person(target, ['c1']);

    expect(result.contacts_restored).toBe(1);
    expect(result.contacts_skipped).toBe(0);
  });

  it('still skips a selected contact matching one Atlas did not create and the snapshot lacks', async () => {
    const target = contacts_target([{ id: 'typed-by-hand', ...SAME_PERSON }]);

    const result = await restore_same_person(target, ['c1']);

    expect(result.contacts_skipped).toBe(1);
    expect(target.created).toEqual([]);
  });
});
