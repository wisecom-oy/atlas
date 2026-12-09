import 'reflect-metadata';

import { describe, expect, it, vi } from 'vitest';
import type { ContactsSnapshotManifest } from '@wisecom/atlas-types';
import { UnreadableObjectsError } from '@wisecom/atlas-types';
import { in_memory_tenant_context } from '@wisecom/atlas-types/testing/tenant-context/in-memory-tenant-context';
import { tenant_factory_for } from '@wisecom/atlas-types/testing/tenant-context/stub-tenant-context-factory';
import {
  CONTACTS_MAILBOX,
  SOURCE_CONTACT_FOLDERS,
} from '@wisecom/atlas-types/testing/contacts/stub-contacts-snapshots';
import { S3ContactsManifestRepository } from '@/adapters/s3-contacts-manifest-repository.adapter';
import { ContactsStatsService } from '@/services/stats/stats.service';
import { contacts_manifest_key, contacts_summary_key } from '@/services/shared/storage-keys';

/** A snapshot with `count` contacts of 100 bytes in the default folder, the first with a photo. */
function manifest(
  snapshot_id: string,
  created_at: string,
  count: number,
): ContactsSnapshotManifest {
  const entries = Array.from({ length: count }, (_, index) => ({
    contact_id: `c-${index}`,
    folder_id: 'src-default',
    storage_key: `contacts/data/${CONTACTS_MAILBOX}/c-${index}`,
    checksum: `c-${index}`,
    size_bytes: 100,
    ...(index === 0
      ? {
          photo_storage_key: `contacts/photos/${CONTACTS_MAILBOX}/p-0`,
          photo_checksum: 'p-0',
          photo_size_bytes: 40,
        }
      : {}),
  }));
  return {
    id: snapshot_id,
    tenant_id: 'tenant-1',
    mailbox_id: CONTACTS_MAILBOX,
    snapshot_id,
    created_at,
    total_contacts: count,
    total_size_bytes: count * 100 + (count > 0 ? 40 : 0),
    folders: SOURCE_CONTACT_FOLDERS,
    entries,
  };
}

/** Two snapshots over two months in encrypted storage, with storage calls recorded. */
async function rig() {
  const harness = in_memory_tenant_context();
  const repo = new S3ContactsManifestRepository();
  await repo.save(harness.ctx, manifest('ct-snap-1-abc', '2026-04-01T00:00:00.000Z', 1));
  await repo.save(harness.ctx, manifest('ct-snap-2-abc', '2026-05-02T00:00:00.000Z', 2));
  const storage = harness.ctx.storage;
  const reads = {
    get: vi.spyOn(storage, 'get'),
    get_with_etag: vi.spyOn(storage, 'get_with_etag'),
    list: vi.spyOn(storage, 'list'),
  };
  const writes = [vi.spyOn(storage, 'put'), vi.spyOn(storage, 'delete'), vi.spyOn(storage, 'copy')];
  const tenant_factory = {
    ...tenant_factory_for(harness.ctx),
    create: () => Promise.reject(new Error('stats opened storage for writing')),
  };
  const service = new ContactsStatsService(tenant_factory, repo);
  const stats = () => service.get_contacts_stats('tenant-1', CONTACTS_MAILBOX);
  return { harness, reads, writes, stats };
}

function snapshot_bytes(harness: ReturnType<typeof in_memory_tenant_context>) {
  return harness.keys().map((key) => [key, harness.raw(key)?.toString('base64')]);
}

describe('ContactsStatsService', () => {
  it('reports the history and the newest snapshot, reading the index and one manifest', async () => {
    const { reads, stats } = await rig();

    const result = await stats();

    expect(result).toMatchObject({
      owner_id: CONTACTS_MAILBOX,
      snapshot_count: 2,
      first_backup_at: '2026-04-01T00:00:00.000Z',
      latest_backup_at: '2026-05-02T00:00:00.000Z',
      latest_snapshot_id: 'ct-snap-2-abc',
      total_contacts: 2,
      total_size_bytes: 240,
      photo_count: 1,
      photo_size_bytes: 40,
      monthly_breakdown: [
        { month: '2026-04', snapshot_count: 1, contact_count: 1, size_bytes: 140 },
        { month: '2026-05', snapshot_count: 1, contact_count: 2, size_bytes: 240 },
      ],
    });
    expect(result.folders.map((f) => [f.folder_name, f.contact_count])).toEqual([
      ['Contacts', 2],
      ['Sub', 0],
    ]);
    expect(reads.get_with_etag.mock.calls).toEqual([[contacts_summary_key(CONTACTS_MAILBOX)]]);
    expect(reads.list).toHaveBeenCalledTimes(1);
    expect(reads.get.mock.calls).toEqual([
      [contacts_manifest_key(CONTACTS_MAILBOX, 'ct-snap-2-abc')],
    ]);
  });

  it('writes nothing to storage', async () => {
    const { harness, writes, stats } = await rig();
    const before = snapshot_bytes(harness);

    await stats();

    for (const write of writes) expect(write).not.toHaveBeenCalled();
    expect(snapshot_bytes(harness)).toEqual(before);
  });

  it('reports zero totals for a mailbox never backed up', async () => {
    const { harness } = await rig();
    const service = new ContactsStatsService(
      tenant_factory_for(harness.ctx),
      new S3ContactsManifestRepository(),
    );

    const result = await service.get_contacts_stats(
      'tenant-1',
      '00000000-0000-0000-0000-00000000ef01',
    );

    expect(result).toMatchObject({ snapshot_count: 0, total_contacts: 0, folders: [] });
    expect(result.latest_backup_at).toBeUndefined();
  });

  it('raises UnreadableObjectsError naming a damaged newest manifest', async () => {
    const { harness, stats } = await rig();
    const key = contacts_manifest_key(CONTACTS_MAILBOX, 'ct-snap-2-abc');
    harness.set_raw(key, Buffer.from('not ciphertext'));

    const error = await stats().catch((err: unknown) => err);

    expect(error).toBeInstanceOf(UnreadableObjectsError);
    expect((error as UnreadableObjectsError).unreadable_keys).toEqual([key]);
  });

  it('raises UnreadableObjectsError naming a damaged manifest the index has no row for', async () => {
    const { harness, stats } = await rig();
    harness.remove(contacts_summary_key(CONTACTS_MAILBOX));
    const key = contacts_manifest_key(CONTACTS_MAILBOX, 'ct-snap-1-abc');
    harness.set_raw(key, Buffer.from('not ciphertext'));

    const error = await stats().catch((err: unknown) => err);

    expect(error).toBeInstanceOf(UnreadableObjectsError);
    expect((error as UnreadableObjectsError).unreadable_keys).toEqual([key]);
  });
});
