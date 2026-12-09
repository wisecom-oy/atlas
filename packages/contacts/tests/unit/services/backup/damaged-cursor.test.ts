import 'reflect-metadata';

import { describe, expect, it } from 'vitest';
import { UnreadableStateError } from '@wisecom/atlas-types';
import { in_memory_tenant_context } from '@wisecom/atlas-types/testing/tenant-context/in-memory-tenant-context';
import {
  contact,
  fake_connector,
  memory_manifests,
} from '@wisecom/atlas-types/testing/contacts/stub-contacts-ports';
import { tenant_factory_for } from '@wisecom/atlas-types/testing/tenant-context/stub-tenant-context-factory';
import { stub_owner_leases } from '@wisecom/atlas-types/testing/stub-owner-leases';
import { S3ContactsDeltaCursorRepository } from '@/adapters/s3-contacts-delta-cursor-repository.adapter';
import { ContactsBackupService } from '@/services/backup/backup.service';
import { contacts_delta_cursor_key } from '@/services/shared/storage-keys';

/** Issue #991: a damaged contacts cursor is named as sync state, and a full backup replaces it. */

const MAILBOX = '00000000-0000-0000-0000-00000000abcd';

function rig() {
  const harness = in_memory_tenant_context();
  const { connector, script } = fake_connector();
  script.deltas = {
    'f-default': { upserted: [contact('c1')], removed_ids: [], delta_link: 'link-1', reset: false },
    'f-sub': { upserted: [], removed_ids: [], delta_link: 'link-2', reset: false },
  };
  const cursors = new S3ContactsDeltaCursorRepository();
  const service = new ContactsBackupService(
    tenant_factory_for(harness.ctx),
    connector,
    memory_manifests(),
    cursors,
    stub_owner_leases().leases,
  );
  harness.set_raw(contacts_delta_cursor_key(MAILBOX), Buffer.from('damaged'));
  return { harness, cursors, service };
}

describe('Contacts backup with a damaged delta cursor', () => {
  it('rejects an incremental run with the key, and says a full backup rebuilds it', async () => {
    const { service } = rig();

    const err = await service
      .backup_contacts('tenant-1', MAILBOX)
      .catch((reason: unknown) => reason);

    expect(err).toBeInstanceOf(UnreadableStateError);
    expect(err).toMatchObject({
      key: contacts_delta_cursor_key(MAILBOX),
      rebuilt_by_full_backup: true,
      code: 'ATLAS_CONTENT_UNREADABLE',
    });
  });

  it('completes a full run without reading it, and writes a readable cursor in its place', async () => {
    const { harness, cursors, service } = rig();

    const result = await service.backup_contacts('tenant-1', MAILBOX, { force_full: true });

    expect(result.summary.healthy).toBe(true);
    const cursor = await cursors.load(harness.ctx, MAILBOX);
    expect(cursor?.delta_link_by_folder).toBeDefined();
  });
});
