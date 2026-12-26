import 'reflect-metadata';
import { describe, expect, it } from 'vitest';
import {
  NotFoundError,
  UnreadableObjectsError,
  type OneDriveManifestEntry,
  type OneDriveSnapshotManifest,
} from '@wisecom/atlas-types';
import { in_memory_tenant_context } from '@wisecom/atlas-types/testing/tenant-context/in-memory-tenant-context';
import { tenant_factory_for } from '@wisecom/atlas-types/testing/tenant-context/stub-tenant-context-factory';
import { S3OneDriveFileVersionIndexRepository } from '@/adapters/s3-onedrive-file-version-index-repository.adapter';
import { S3OneDriveManifestRepository } from '@/adapters/s3-onedrive-manifest-repository.adapter';
import { OneDriveCatalogService } from '@/services/catalog/catalog.service';

const OWNER = '00000000-0000-0000-0000-00000000abcd';

function snapshot_id(day: number): string {
  return `onedrive-snap-${Date.UTC(2026, 0, day)}-aa`;
}

function manifest(day: number, files: Record<string, 'updated' | 'deleted'>) {
  const entries = Object.entries(files).map(([file_id, change_type]): OneDriveManifestEntry => ({
    file_id,
    drive_id: 'drive-1',
    file_name: `${file_id} of day ${day}`,
    parent_path: '/',
    size_bytes: 1,
    backup_at: '2026-01-01T00:00:00.000Z',
    change_type,
  }));
  return {
    id: `id-${day}`,
    tenant_id: 't',
    owner_id: OWNER,
    snapshot_id: snapshot_id(day),
    created_at: new Date(Date.UTC(2026, 0, day)),
    total_files: entries.length,
    total_size_bytes: 1,
    entries,
  } satisfies OneDriveSnapshotManifest;
}

async function stored_drive() {
  const bucket = in_memory_tenant_context();
  const manifests = new S3OneDriveManifestRepository();
  await manifests.save(bucket.ctx, manifest(1, { a: 'updated', b: 'updated', c: 'updated' }));
  await manifests.save(bucket.ctx, manifest(2, { b: 'deleted', c: 'updated', d: 'updated' }));
  const catalog = new OneDriveCatalogService(
    tenant_factory_for(bucket.ctx),
    manifests,
    new S3OneDriveFileVersionIndexRepository(),
  );
  const list = async (day: number, page_size: number): Promise<string[][]> => {
    const pages: string[][] = [];
    const listing = catalog.list_onedrive_snapshot_items('t', OWNER, snapshot_id(day), page_size);
    for await (const page of listing) pages.push(page.map((entry) => entry.file_name));
    return pages;
  };
  return { bucket, list };
}

describe('OneDriveCatalogService.list_onedrive_snapshot_items (issue #1169)', () => {
  it('pages through the newest entry of every item, leaving deleted ones out', async () => {
    const { bucket, list } = await stored_drive();

    expect(await list(2, 2)).toEqual([['c of day 2', 'd of day 2'], ['a of day 1']]);
    expect(await list(1, 2)).toEqual([['a of day 1', 'b of day 1'], ['c of day 1']]);
    expect(bucket.destroyed()).toBe(2);
  });

  it('rejects when the snapshot does not exist', async () => {
    const { list } = await stored_drive();

    await expect(list(9, 1)).rejects.toBeInstanceOf(NotFoundError);
  });

  it('rejects when a manifest the chain needs is damaged, naming it', async () => {
    const { bucket, list } = await stored_drive();
    const damaged = bucket.keys().find((key) => key.endsWith(`/${snapshot_id(1)}.json`))!;
    bucket.set_raw(damaged, Buffer.from('damaged beyond decryption'));

    const listing = list(2, 1);

    await expect(listing).rejects.toBeInstanceOf(UnreadableObjectsError);
    await expect(listing).rejects.toMatchObject({ unreadable_keys: [damaged] });
  });
});
