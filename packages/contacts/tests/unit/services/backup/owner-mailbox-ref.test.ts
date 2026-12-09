import 'reflect-metadata';

import type { ContactsConnector, MailboxRef } from '@wisecom/atlas-types';
import {
  contact,
  fake_connector,
  memory_cursors,
  memory_manifests,
} from '@wisecom/atlas-types/testing/contacts/stub-contacts-ports';
import { stub_owner_leases } from '@wisecom/atlas-types/testing/stub-owner-leases';
import { stub_tenant_context } from '@wisecom/atlas-types/testing/tenant-context/stub-tenant-context';
import { tenant_factory_for } from '@wisecom/atlas-types/testing/tenant-context/stub-tenant-context-factory';
import { describe, expect, it } from 'vitest';

import { ContactsBackupService } from '@/services/backup/backup.service';
import { ContactsStatusService } from '@/services/status/status.service';

/** Issue #1083: backup and status read only the mailbox they were asked about. */

const TENANT = 'tenant-1';
const MAILBOX = '00000000-0000-0000-0000-00000000abcd';
const OWNER: MailboxRef = { tenant_id: TENANT, mailbox_id: MAILBOX };

/** Every read a backup makes: folders, deltas, the attachment listing and a photo. */
const BACKUP_READS = [
  'list_contact_folders',
  'fetch_contact_delta',
  'list_contact_ids_with_attachments',
  'fetch_contact_photo',
] as const satisfies readonly (keyof ContactsConnector)[];

/** Backup and status services over one fake connector whose folders each hold a contact. */
function harness() {
  const fake = fake_connector();
  fake.script.deltas = {
    'f-default': { upserted: [contact('c1')], removed_ids: [], delta_link: 'link-1', reset: false },
    'f-sub': { upserted: [contact('c2')], removed_ids: [], delta_link: 'link-2', reset: false },
  };
  const manifests = memory_manifests();
  const cursors = memory_cursors();
  const factory = tenant_factory_for(stub_tenant_context().ctx);
  return {
    fake,
    backup: new ContactsBackupService(
      factory,
      fake.connector,
      manifests,
      cursors,
      stub_owner_leases().leases,
    ),
    status: new ContactsStatusService(factory, fake.connector, manifests, cursors),
  };
}

/** The mailboxes the connector calls named, and the methods called. */
function mailbox_calls(h: ReturnType<typeof harness>) {
  return {
    mailboxes: h.fake.mailboxes.map((call) => call.mailbox),
    methods: new Set(h.fake.mailboxes.map((call) => call.method)),
  };
}

describe('contacts reads name the owner mailbox (issue #1083)', () => {
  it('sends every backup read to the backed-up mailbox', async () => {
    const h = harness();

    await h.backup.backup_contacts(TENANT, MAILBOX);

    const { mailboxes, methods } = mailbox_calls(h);
    expect([...methods].sort()).toEqual([...BACKUP_READS].sort());
    expect(mailboxes).toEqual(mailboxes.map(() => OWNER));
  });

  it('sends every status peek read to the checked mailbox, normalised', async () => {
    const h = harness();
    await h.backup.backup_contacts(TENANT, MAILBOX);
    h.fake.mailboxes.length = 0;

    await h.status.check_contacts_status(TENANT, MAILBOX.toUpperCase());

    const { mailboxes, methods } = mailbox_calls(h);
    expect([...methods].sort()).toEqual(['fetch_contact_delta', 'list_contact_folders']);
    expect(mailboxes).toEqual(mailboxes.map(() => OWNER));
  });
});
