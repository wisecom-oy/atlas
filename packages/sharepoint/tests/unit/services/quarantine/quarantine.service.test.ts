import 'reflect-metadata';
import { describe, expect, it } from 'vitest';
import type { SharePointSnapshotManifest, TenantContextFactory } from '@wisecom/atlas-types';
import { NotFoundError } from '@wisecom/atlas-types';
import { in_memory_tenant_context } from '@wisecom/atlas-types/testing/tenant-context/in-memory-tenant-context';
import { stub_owner_leases } from '@wisecom/atlas-types/testing/stub-owner-leases';
import { S3SharePointManifestRepository } from '@/adapters/s3-sharepoint-manifest-repository.adapter';
import { S3SharePointFileVersionIndexRepository } from '@/adapters/s3-sharepoint-file-version-index-repository.adapter';
import { SharePointQuarantineService } from '@/services/quarantine/quarantine.service';
import { sharepoint_manifest_key, sharepoint_run_index_key } from '@/services/shared/storage-keys';

const SITE =
  'contoso.sharepoint.com,00000000-0000-0000-0000-000000000001,00000000-0000-0000-0000-000000000002';
const SNAPSHOT = 'sp-snap-1000-abc';
const MANIFEST_KEY = sharepoint_manifest_key(SITE, SNAPSHOT);
const INDEX_KEY = sharepoint_run_index_key(SITE, SNAPSHOT);

async function rig() {
  const harness = in_memory_tenant_context();
  const manifests = new S3SharePointManifestRepository();
  const indexes = new S3SharePointFileVersionIndexRepository();
  await manifests.save(harness.ctx, {
    id: 'm',
    tenant_id: 'tenant-1',
    site_id: SITE,
    snapshot_id: SNAPSHOT,
    created_at: new Date(1000),
    total_files: 0,
    total_size_bytes: 0,
    entries: [],
  } satisfies SharePointSnapshotManifest);
  await indexes.write_run_index(harness.ctx, SITE, SNAPSHOT, [
    { file_id: 'file-1', site_id: SITE, versions: [] },
  ]);
  const leases = stub_owner_leases();
  const factory = { create: async () => harness.ctx } as unknown as TenantContextFactory;
  const service = new SharePointQuarantineService(factory, manifests, indexes, leases.leases);
  const damage = (key: string): void => harness.set_raw(key, Buffer.from('garbage'));
  return { harness, manifests, service, damage, leases };
}

describe('SharePointQuarantineService (issue #631)', () => {
  it('moves a damaged manifest aside and drops it from the site listing', async () => {
    const { harness, manifests, service, damage } = await rig();
    damage(MANIFEST_KEY);

    const result = await service.quarantine_unreadable_object('tenant-1', MANIFEST_KEY);

    expect(result).toMatchObject({
      kind: 'manifest',
      quarantine_key: `_quarantine/${MANIFEST_KEY}`,
    });
    expect(await manifests.list_readable_snapshots_by_site(harness.ctx, SITE)).toEqual({
      manifests: [],
      unreadable_keys: [],
    });
    expect(harness.raw(MANIFEST_KEY)).toBeUndefined();
    expect(harness.raw(`_quarantine/${MANIFEST_KEY}`)).toEqual(Buffer.from('garbage'));
  });

  it('moves a damaged version index aside under the site lease', async () => {
    const { harness, service, damage, leases } = await rig();
    damage(INDEX_KEY);

    const result = await service.quarantine_unreadable_object('tenant-1', INDEX_KEY);

    expect(result.kind).toBe('version_index');
    expect(harness.raw(INDEX_KEY)).toBeUndefined();
    expect(harness.raw(`_quarantine/${INDEX_KEY}`)).toEqual(Buffer.from('garbage'));
    expect(leases.requests[0]).toMatchObject({ workload: 'sharepoint' });
    expect(leases.held()).toBe(0);
  });

  it('refuses a manifest and a version index that read cleanly and leaves them in place', async () => {
    const { harness, service } = await rig();
    const before = harness.keys();

    await expect(
      service.quarantine_unreadable_object('tenant-1', MANIFEST_KEY),
    ).rejects.toBeInstanceOf(NotFoundError);
    await expect(service.quarantine_unreadable_object('tenant-1', INDEX_KEY)).rejects.toThrow(
      /reads cleanly/,
    );
    expect(harness.keys()).toEqual(before);
  });
});
