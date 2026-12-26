import 'reflect-metadata';
import { describe, expect, it } from 'vitest';
import { NotFoundError, UnreadableObjectsError, type Manifest } from '@wisecom/atlas-types';
import { in_memory_tenant_context } from '@wisecom/atlas-types/testing/tenant-context/in-memory-tenant-context';
import { tenant_factory_for } from '@wisecom/atlas-types/testing/tenant-context/stub-tenant-context-factory';
import { S3OutlookManifestRepository } from '@/adapters/s3-outlook-manifest-repository.adapter';
import { CatalogService } from '@/services/catalog/catalog.service';
import { make_manifest } from './catalog-service.fixtures';

const OWNER = '00000000-0000-0000-0000-00000000abcd';

function manifest(day: number, ids: string[], removed: string[] = []): Manifest {
  return make_manifest({
    id: `id-${day}`,
    owner_id: OWNER,
    snapshot_id: `snap-${day}`,
    created_at: new Date(Date.UTC(2026, 0, day)),
    entries: ids.map((object_id) => ({
      object_id,
      storage_key: `data/${OWNER}/${object_id}-${day}`,
      checksum: 'c',
      size_bytes: 1,
      folder_id: 'folder-1',
    })),
    removed_object_ids: removed,
  });
}

async function stored_mailbox() {
  const bucket = in_memory_tenant_context();
  const manifests = new S3OutlookManifestRepository();
  await manifests.save(bucket.ctx, manifest(1, ['a', 'b', 'c']));
  await manifests.save(bucket.ctx, manifest(2, ['c', 'd'], ['b']));
  await manifests.save(bucket.ctx, manifest(3, ['e']));
  const catalog = new CatalogService(tenant_factory_for(bucket.ctx), manifests);
  const list = async (snapshot_id: string, page_size: number): Promise<string[][]> => {
    const pages: string[][] = [];
    for await (const page of catalog.list_snapshot_items('t', snapshot_id, page_size)) {
      pages.push(page.map((entry) => entry.storage_key.split('/').at(-1)!));
    }
    return pages;
  };
  return { bucket, catalog, list };
}

describe('CatalogService.list_snapshot_items (issue #1169)', () => {
  it('pages through the live messages of the chain, each with its newest entry', async () => {
    const { list } = await stored_mailbox();

    expect(await list('snap-2', 2)).toEqual([['c-2', 'd-2'], ['a-1']]);
  });

  it('closes its context before the first page and reads nothing after it', async () => {
    const { bucket, catalog } = await stored_mailbox();
    const pages = catalog.list_snapshot_items('t', 'snap-3', 1);

    await pages.next();
    expect(bucket.destroyed()).toBe(1);
    for (const key of bucket.keys()) bucket.remove(key);

    expect((await pages.next()).value).toHaveLength(1);
  });

  it('rejects before any page when no snapshot has the ID', async () => {
    const { catalog } = await stored_mailbox();

    await expect(catalog.list_snapshot_items('t', 'snap-9', 1).next()).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });

  it('rejects before any page when a manifest the chain needs is damaged', async () => {
    const { bucket, list } = await stored_mailbox();
    const damaged = `manifests/${OWNER}/snap-1.json`;
    bucket.set_raw(damaged, Buffer.from('damaged beyond decryption'));

    const listing = list('snap-3', 1);

    await expect(listing).rejects.toBeInstanceOf(UnreadableObjectsError);
    await expect(listing).rejects.toMatchObject({ unreadable_keys: [damaged] });
  });
});
