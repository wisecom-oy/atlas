import 'reflect-metadata';
import { describe, expect, it } from 'vitest';
import type {
  SharePointManifestEntry,
  SharePointSnapshotManifest,
  TenantContextFactory,
} from '@wisecom/atlas-types';
import { in_memory_tenant_context } from '@wisecom/atlas-types/testing/tenant-context/in-memory-tenant-context';
import { stub_owner_leases } from '@wisecom/atlas-types/testing/stub-owner-leases';
import { S3SharePointManifestRepository } from '@/adapters/s3-sharepoint-manifest-repository.adapter';
import { S3SharePointFileVersionIndexRepository } from '@/adapters/s3-sharepoint-file-version-index-repository.adapter';
import { SharePointSnapshotPruneService } from '@/services/retention/prune.service';
import {
  sharepoint_data_key,
  sharepoint_manifest_key,
  sharepoint_run_index_key,
} from '@/services/shared/storage-keys';

/**
 * A real prune over the in-memory tenant: the oldest kept snapshot is folded into a baseline that
 * still restores what the removed one contributed, and the removed snapshot's objects go.
 */

const SITE =
  'contoso.sharepoint.com,00000000-0000-0000-0000-000000000001,00000000-0000-0000-0000-000000000002';
const DAY_1 = new Date(Date.UTC(2026, 0, 1));
const DAY_2 = new Date(Date.UTC(2026, 0, 2));
const SNAP_1 = `sp-snap-${DAY_1.getTime()}-aa`;
const SNAP_2 = `sp-snap-${DAY_2.getTime()}-aa`;

function entry(file_id: string, blob: string, backup_at: Date): SharePointManifestEntry {
  return {
    file_id,
    drive_id: 'drive-1',
    file_name: `${file_id}.docx`,
    parent_path: '/',
    size_bytes: 10,
    storage_key: sharepoint_data_key(SITE, blob),
    checksum: `sha-${blob}`,
    backup_at: backup_at.toISOString(),
    change_type: 'created',
  };
}

function manifest(
  snapshot_id: string,
  created_at: Date,
  entries: SharePointManifestEntry[],
): SharePointSnapshotManifest {
  return {
    id: `id-${snapshot_id}`,
    tenant_id: 'tenant-1',
    site_id: SITE,
    snapshot_id,
    created_at,
    total_files: entries.length,
    total_size_bytes: 10 * entries.length,
    entries,
  };
}

async function seeded_site() {
  const harness = in_memory_tenant_context();
  const manifests = new S3SharePointManifestRepository();
  const indexes = new S3SharePointFileVersionIndexRepository();
  for (const blob of ['a', 'b', 'b2']) {
    await harness.ctx.storage.put(sharepoint_data_key(SITE, blob), Buffer.alloc(10));
  }
  await manifests.save(
    harness.ctx,
    manifest(SNAP_1, DAY_1, [entry('f1', 'a', DAY_1), entry('f2', 'b', DAY_1)]),
  );
  await manifests.save(harness.ctx, manifest(SNAP_2, DAY_2, [entry('f2', 'b2', DAY_2)]));
  await indexes.write_run_index(harness.ctx, SITE, SNAP_1, [
    {
      file_id: 'f2',
      site_id: SITE,
      versions: [
        {
          snapshot_id: SNAP_1,
          backup_at: DAY_1.toISOString(),
          drive_id: 'drive-1',
          file_name: 'f2.docx',
          parent_path: '/',
          version_id: '1.0',
          size_bytes: 10,
          storage_key: sharepoint_data_key(SITE, 'b'),
          change_type: 'updated',
        },
      ],
    },
  ]);
  const factory = {
    create_readonly: async () => harness.ctx,
  } as unknown as TenantContextFactory;
  const leases = stub_owner_leases();
  const service = new SharePointSnapshotPruneService(factory, manifests, indexes, leases.leases);
  return { harness, manifests, service, leases };
}

describe('SharePointSnapshotPruneService baseline fold', () => {
  it('folds the removed snapshot into the kept one, so the kept one still restores every file', async () => {
    const { harness, manifests, service, leases } = await seeded_site();

    const result = await service.prune_snapshots('tenant-1', SITE, { before: DAY_2 });

    expect(result.removed_snapshot_ids).toEqual([SNAP_1]);
    expect(result.baseline_snapshot_ids).toEqual([SNAP_2]);
    expect(result.interrupted).toBe(false);
    const baseline = await manifests.find_by_snapshot(harness.ctx, SITE, SNAP_2);
    expect(baseline?.entries.map((kept) => `${kept.file_id}:${kept.storage_key}`).sort()).toEqual([
      `f1:${sharepoint_data_key(SITE, 'a')}`,
      `f2:${sharepoint_data_key(SITE, 'b2')}`,
    ]);
    expect(leases.held()).toBe(0);
  });

  it('removes the older manifest and moves its version rows into the kept run index', async () => {
    const { harness, service } = await seeded_site();

    await service.prune_snapshots('tenant-1', SITE, { before: DAY_2 });

    const keys = harness.keys();
    expect(keys).not.toContain(sharepoint_manifest_key(SITE, SNAP_1));
    expect(keys).toContain(sharepoint_manifest_key(SITE, SNAP_2));
    expect(keys).not.toContain(sharepoint_run_index_key(SITE, SNAP_1));
    expect(keys).toContain(sharepoint_run_index_key(SITE, SNAP_2));
  });

  it('changes nothing in a dry run while reporting what a run would remove', async () => {
    const { harness, service } = await seeded_site();
    const before = harness.keys();

    const result = await service.prune_snapshots('tenant-1', SITE, {
      before: DAY_2,
      dry_run: true,
    });

    expect(result.dry_run).toBe(true);
    expect(result.removed_snapshot_ids).toEqual([SNAP_1]);
    expect(harness.keys()).toEqual(before);
  });
});
