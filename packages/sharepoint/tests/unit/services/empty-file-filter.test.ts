import 'reflect-metadata';

import { PassThrough } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import { NotFoundError, type SharePointSnapshotManifest } from '@wisecom/atlas-types';
import { stub_drive_restore_connector } from '@wisecom/atlas-types/testing/drive/stub-drive-restore-connector';
import { drive_chain_reads } from '@wisecom/atlas-types/testing/snapshot-manifests/stub-drive-manifest-chain';
import { readable_manifests } from '@wisecom/atlas-types/testing/snapshot-manifests/readable-listing';
import { stub_owner_leases } from '@wisecom/atlas-types/testing/stub-owner-leases';
import { in_memory_tenant_context } from '@wisecom/atlas-types/testing/tenant-context/in-memory-tenant-context';
import { tenant_factory_for } from '@wisecom/atlas-types/testing/tenant-context/stub-tenant-context-factory';
import { SharePointRestoreService } from '@/services/restore/restore.service';
import { SharePointSaveService } from '@/services/save/save.service';

/**
 * Issue #1133: an empty file filter selected the whole snapshot, so an SDK caller whose list came
 * out empty restored every file, in place over the live ones when asked to.
 */
function services_over_two_files() {
  const store = in_memory_tenant_context('tenant-1');
  const entries = ['a.docx', 'b.docx'].map((file_name) => ({
    file_id: file_name,
    drive_id: 'drive-1',
    file_name,
    parent_path: '/Documents',
    size_bytes: 1,
    change_type: 'created',
    backup_at: '2026-11-01T00:00:00.000Z',
    storage_key: `sharepoint/data/${file_name}`,
    checksum: '0'.repeat(64),
  }));
  const manifest = {
    snapshot_id: 'snap-1',
    site_id: 'owner-1',
    created_at: new Date('2026-11-01T00:00:00.000Z'),
    entries,
  } as unknown as SharePointSnapshotManifest;
  const manifests = {
    find_by_snapshot: vi.fn().mockResolvedValue(manifest),
    list_readable_snapshots_by_site: vi.fn().mockResolvedValue(readable_manifests([])),
    ...drive_chain_reads('sharepoint'),
  } as never;
  const { connector, calls } = stub_drive_restore_connector([
    { drive_id: 'drive-1', drive_name: 'Documents' },
  ]);
  const factory = tenant_factory_for(store.ctx);
  const { leases } = stub_owner_leases();
  return {
    restore: new SharePointRestoreService(factory, connector as never, manifests, leases),
    save: new SharePointSaveService(factory, manifests),
    graph_calls: calls,
  };
}

describe('SharePoint with an empty file filter (issue #1133)', () => {
  it('refuses a restore before any Graph call', async () => {
    const { restore, graph_calls } = services_over_two_files();

    const run = restore.restore_sharepoint('tenant-1', 'owner-1', {
      snapshot_id: 'snap-1',
      file_filter: [],
      in_place: true,
      conflict_behavior: 'replace',
    });

    await expect(run).rejects.toBeInstanceOf(NotFoundError);
    await expect(run).rejects.toThrow('The file filter is empty');
    expect(graph_calls).toEqual([]);
  });

  it('refuses a save before it writes to the output', async () => {
    const { save } = services_over_two_files();
    const output = new PassThrough();
    output.on('error', () => undefined);
    const written = vi.fn();
    output.on('data', written);

    const run = save.save_snapshot('tenant-1', 'owner-1', {
      snapshot_id: 'snap-1',
      file_filter: [],
      output,
    });

    await expect(run).rejects.toBeInstanceOf(NotFoundError);
    expect(written).not.toHaveBeenCalled();
  });
});
