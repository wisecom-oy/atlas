import 'reflect-metadata';
import { describe, expect, it } from 'vitest';
import type {
  SharePointFileVersionIndex,
  SharePointFileVersionRecord,
  SharePointManifestEntry,
  SharePointSnapshotManifest,
  TenantContext,
} from '@wisecom/atlas-types';
import { in_memory_versioned_storage } from '@wisecom/atlas-types/testing/object-storage/in-memory-versioned-storage';
import { read_only_storage } from '@wisecom/atlas-types/testing/object-storage/read-only-storage';
import {
  content_keys_under,
  run_content_sweep,
} from '@wisecom/atlas-types/testing/retention/content-sweep-outcome';
import { stub_owner_leases } from '@wisecom/atlas-types/testing/stub-owner-leases';
import { in_memory_tenant_context } from '@wisecom/atlas-types/testing/tenant-context/in-memory-tenant-context';
import { tenant_factory_for } from '@wisecom/atlas-types/testing/tenant-context/stub-tenant-context-factory';
import { S3SharePointFileVersionIndexRepository } from '@/adapters/s3-sharepoint-file-version-index-repository.adapter';
import { S3SharePointManifestRepository } from '@/adapters/s3-sharepoint-manifest-repository.adapter';
import { SharePointSnapshotPruneService } from '@/services/retention/prune.service';
import { SharePointReferencedContentService } from '@/services/retention/referenced-content.service';
import { SHAREPOINT_KEYS } from '@/services/shared/storage-keys';

/** Issue #1150: the content a SharePoint site's manifests and version indexes reference, read only. */

const OWNER = 'dddddddd-0000-4000-8000-000000000004';
const CONTENT = [SHAREPOINT_KEYS.data_prefix_for(OWNER)];
const blob = (name: string): string => SHAREPOINT_KEYS.data_key(OWNER, name);
const snapshot_id = (n: number): string => `sp-snap-${Date.UTC(2026, 0, n)}-aaaaaa`;
const manifest_key = (n: number): string => SHAREPOINT_KEYS.manifest_key(OWNER, snapshot_id(n));
const LEGACY_INDEX = `${SHAREPOINT_KEYS.index_prefix_for(OWNER)}files/f1.json`;

function version_index(file_id: string, name: string, n: number): SharePointFileVersionIndex {
  const row = {
    snapshot_id: snapshot_id(n),
    backup_at: new Date(Date.UTC(2026, 0, n)).toISOString(),
    drive_id: 'drive-1',
    file_name: `${file_id}.txt`,
    parent_path: '/',
    size_bytes: 1,
    change_type: 'updated',
    storage_key: blob(name),
  } as SharePointFileVersionRecord;
  return { file_id, site_id: OWNER, versions: [row] };
}

/**
 * Two snapshots whose content is named in every place a drive names it: `m1` and `m2` by manifest
 * entries, `run-only` by a run's version index, `legacy-only` by a per-file index of an old Atlas.
 * Nothing names `orphan`.
 */
async function rig() {
  const ctx: TenantContext = {
    ...in_memory_tenant_context('t').ctx,
    storage: in_memory_versioned_storage().storage,
  };
  const manifests = new S3SharePointManifestRepository();
  const indexes = new S3SharePointFileVersionIndexRepository();
  const put = (key: string, body: unknown): Promise<void> =>
    ctx.storage.put(key, ctx.encrypt(Buffer.from(JSON.stringify(body)), key));
  const save = (n: number, name: string): Promise<void> =>
    manifests.save(ctx, {
      id: `${OWNER}-${snapshot_id(n)}`,
      tenant_id: 't',
      site_id: OWNER,
      snapshot_id: snapshot_id(n),
      created_at: new Date(Date.UTC(2026, 0, n)),
      total_files: 1,
      total_size_bytes: 1,
      entries: [
        {
          file_id: `f${n}`,
          drive_id: 'drive-1',
          file_name: `f${n}.txt`,
          parent_path: '/',
          size_bytes: 1,
          storage_key: blob(name),
          backup_at: '2026-01-01T00:00:00.000Z',
          change_type: 'created',
        } as SharePointManifestEntry,
      ],
    } satisfies SharePointSnapshotManifest);

  for (const name of ['m1', 'm2', 'run-only', 'legacy-only', 'orphan']) await put(blob(name), name);
  await save(1, 'm1');
  await save(2, 'm2');
  await indexes.write_run_index(ctx, OWNER, snapshot_id(2), [version_index('f2', 'run-only', 2)]);
  await put(LEGACY_INDEX, version_index('f1', 'legacy-only', 1));

  const view = read_only_storage(ctx.storage);
  const find = async (owner = OWNER) =>
    new SharePointReferencedContentService(
      tenant_factory_for({ ...ctx, storage: view.storage }),
      manifests,
      indexes,
    ).find_referenced_content('t', owner, {
      candidates: await content_keys_under(ctx.storage, CONTENT),
    });
  const prune = new SharePointSnapshotPruneService(
    tenant_factory_for(ctx),
    manifests,
    indexes,
    stub_owner_leases().leases,
  );
  return { ctx, put, find, prune, view };
}

describe('SharePointReferencedContentService', () => {
  it('answers as the sweep decides, from a store that refuses every write', async () => {
    const { ctx, find, prune, view } = await rig();

    const answer = await find();
    const sweep = await run_content_sweep(ctx.storage, CONTENT, (options) =>
      prune.prune_snapshots('t', OWNER, options),
    );

    expect(sweep.deleted).toEqual([blob('orphan')]);
    expect(answer).toEqual({
      status: 'complete',
      referenced: sweep.kept,
      unreferenced: sweep.deleted,
    });
    expect(answer).toMatchObject({
      referenced: ['legacy-only', 'm1', 'm2', 'run-only'].map(blob),
    });
    expect(view.refused).toEqual([]);
  });

  it('finds the same site whatever the case of its id', async () => {
    const { find } = await rig();

    expect(await find(OWNER.toUpperCase())).toEqual(await find());
  });

  it.each([
    ['manifest', manifest_key(1)],
    ['run index', SHAREPOINT_KEYS.run_index_key(OWNER, snapshot_id(2))],
    ['legacy per-file index', LEGACY_INDEX],
  ])('has no answer while a %s is damaged, and names it', async (_label, key) => {
    const { ctx, find } = await rig();
    await ctx.storage.put(key, Buffer.from('damaged'));

    expect(await find()).toEqual({
      status: 'unknown',
      reason: 'unreadable_objects',
      unreadable_keys: [key],
    });
  });

  it('has no answer for a manifest in an entry part layout of a newer Atlas', async () => {
    const { put, find } = await rig();
    await put(manifest_key(3), {
      site_id: OWNER,
      snapshot_id: snapshot_id(3),
      created_at: '2026-01-03T00:00:00.000Z',
      entry_parts: { version: 99 },
    });

    expect(await find()).toMatchObject({ status: 'unknown', reason: 'unreadable_objects' });
  });

  it.each([
    ['manifest', manifest_key(3)],
    ['version index', SHAREPOINT_KEYS.run_index_key(OWNER, snapshot_id(3))],
  ])('has no answer while a %s is quarantined', async (_label, key) => {
    const { ctx, find } = await rig();
    await ctx.storage.put(`_quarantine/${key}`, Buffer.from('damaged'));

    expect(await find()).toEqual({ status: 'unknown', reason: 'quarantined_objects' });
  });
});
