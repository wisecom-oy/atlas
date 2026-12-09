/**
 * Issue #1054: the contact IDs a snapshot listing shows, the entries `get_contacts_snapshot`
 * returns and `atlas contacts list -s` prints, are the IDs `restore_contacts` accepts in
 * `contact_ids` and `read_contact` reads.
 */
import 'reflect-metadata';

import { describe, expect, it } from 'vitest';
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
  stored_contact,
} from '@wisecom/atlas-types/testing/contacts/stub-contacts-snapshots';
import { stub_owner_leases } from '@wisecom/atlas-types/testing/stub-owner-leases';
import { stub_tenant_context } from '@wisecom/atlas-types/testing/tenant-context/stub-tenant-context';

import { ContactsCatalogService } from '@/services/catalog/catalog.service';
import { ContactsRestoreService } from '@/services/restore/restore.service';

const TENANT = 'tenant-1';

/** Catalog and restore services over the same stored snapshot of three contacts. */
async function seeded_services() {
  const objects: Record<string, Buffer> = {};
  const entries = [
    stored_contact(objects, 'c1', 'src-default', contact('c1')),
    stored_contact(objects, 'c2', 'src-default', contact('c2')),
    stored_contact(objects, 'c3', 'src-default', contact('c3')),
  ];
  const { ctx } = stub_tenant_context(objects);
  const manifests = memory_manifests();
  await manifests.save(ctx, contacts_snapshot(entries));
  const target = contacts_target();
  const tenant_factory = tenant_factory_for(ctx);
  return {
    target,
    catalog: new ContactsCatalogService(tenant_factory, manifests),
    restore: new ContactsRestoreService(
      tenant_factory,
      target.connector,
      manifests,
      stub_owner_leases().leases,
    ),
  };
}

describe('listed contact IDs (issue #1054)', () => {
  it('restores the one contact whose listed ID is selected', async () => {
    const { target, catalog, restore } = await seeded_services();
    const listed = await catalog.get_contacts_snapshot(TENANT, CONTACTS_MAILBOX, CONTACTS_SNAPSHOT);
    const chosen = listed.entries[1]!;

    const result = await restore.restore_contacts(TENANT, CONTACTS_MAILBOX, {
      snapshot_id: CONTACTS_SNAPSHOT,
      contact_ids: [chosen.contact_id],
    });

    expect(result.unmatched_contact_ids).toBeUndefined();
    expect(target.created.map((c) => c.payload['displayName'])).toEqual(['Contact c2']);
  });

  it('matches every listed ID, so selecting all of them restores the whole snapshot', async () => {
    const { catalog, restore } = await seeded_services();
    const listed = await catalog.get_contacts_snapshot(TENANT, CONTACTS_MAILBOX, CONTACTS_SNAPSHOT);

    const result = await restore.restore_contacts(TENANT, CONTACTS_MAILBOX, {
      snapshot_id: CONTACTS_SNAPSHOT,
      contact_ids: listed.entries.map((entry) => entry.contact_id),
    });

    expect(result.unmatched_contact_ids).toBeUndefined();
    expect(result.contacts_restored + result.contacts_skipped).toBe(listed.entries.length);
  });

  it('reads the contact a listed ID names', async () => {
    const { catalog } = await seeded_services();
    const listed = await catalog.get_contacts_snapshot(TENANT, CONTACTS_MAILBOX, CONTACTS_SNAPSHOT);
    const chosen = listed.entries[2]!;

    const stored = await catalog.read_contact(
      TENANT,
      CONTACTS_MAILBOX,
      CONTACTS_SNAPSHOT,
      chosen.contact_id,
    );

    expect(stored.contact_id).toBe(chosen.contact_id);
    expect(stored.contact['displayName']).toBe('Contact c3');
  });
});
