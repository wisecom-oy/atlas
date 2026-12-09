import { createHash } from 'node:crypto';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type {
  DrivePermission,
  OneDriveConnector,
  OneDriveManifestEntry,
  OneDriveManifestRepository,
  OneDriveSnapshotManifest,
} from '@wisecom/atlas-types';
import {
  stub_drive_restore_connector,
  type DriveRestoreCall,
  type DriveRestoreConnector,
} from '@wisecom/atlas-types/testing/drive/stub-drive-restore-connector';
import { stub_owner_leases } from '@wisecom/atlas-types/testing/stub-owner-leases';
import { drive_chain_reads } from '@wisecom/atlas-types/testing/snapshot-manifests/stub-drive-manifest-chain';
import { readable_manifests } from '@wisecom/atlas-types/testing/snapshot-manifests/readable-listing';
import { in_memory_tenant_context } from '@wisecom/atlas-types/testing/tenant-context/in-memory-tenant-context';
import { tenant_factory_for } from '@wisecom/atlas-types/testing/tenant-context/stub-tenant-context-factory';
import { OneDriveRestoreService } from '@/services/restore/restore.service';

/**
 * Issue #1083. A restore with `target_owner_id` writes into another user's OneDrive, so every
 * connector call it makes must name the target owner and the target's drive. The snapshot of
 * `SOURCE` is restored into `TARGET` and each call is checked for where it was addressed.
 */

const TENANT = 'tenant-1';
const SOURCE = '00000000-0000-0000-0000-00000000aaaa';
const TARGET = '00000000-0000-0000-0000-00000000beef';
const SOURCE_DRIVE = 'drive-source';
const TARGET_DRIVE = 'drive-target';

/** Where an owner-level call and a drive-level call must be addressed. */
const AT_TARGET = { tenant_id: TENANT, owner_id: TARGET };
const IN_TARGET_DRIVE = { ...AT_TARGET, drive_id: TARGET_DRIVE };

/** Every connector call a restore makes, with where it must be addressed. */
const EXPECTED: [keyof DriveRestoreConnector, Omit<DriveRestoreCall, 'method' | 'item_id'>][] = [
  ['list_drives', AT_TARGET],
  ['create_folder', IN_TARGET_DRIVE],
  ['upload_small_file', IN_TARGET_DRIVE],
  ['upload_large_file', IN_TARGET_DRIVE],
  ['grant_item_access', { drive_id: TARGET_DRIVE }],
  ['create_item_link', { drive_id: TARGET_DRIVE }],
];

const GRANT: DrivePermission = { roles: ['write'], granted_to: { type: 'user', id: 'user-id' } };
const LINK: DrivePermission = { roles: ['read'], link: { type: 'view', scope: 'organization' } };
const SMALL = Buffer.from('small file content');
/** Past the 4 MiB small-file limit, so the restore streams it through an upload session. */
const LARGE = Buffer.alloc(5 * 1024 * 1024, 7);

function sha256(content: Buffer): string {
  return createHash('sha256').update(content).digest('hex');
}

function file(file_id: string, content: Buffer, parent_path: string): OneDriveManifestEntry {
  return {
    file_id,
    drive_id: SOURCE_DRIVE,
    file_name: `${file_id}.bin`,
    parent_path,
    size_bytes: content.length,
    change_type: 'created',
    backup_at: '2026-11-01T00:00:00.000Z',
    storage_key: `onedrive/data/${file_id}`,
    checksum: sha256(content),
    permissions: [GRANT, LINK],
  };
}

/** A shared folder no file lives under, so only the folder pass creates it. */
const SHARED_FOLDER: OneDriveManifestEntry = {
  file_id: 'folder-1',
  drive_id: SOURCE_DRIVE,
  file_name: 'Shared',
  parent_path: '/',
  size_bytes: 0,
  change_type: 'created',
  backup_at: '2026-11-01T00:00:00.000Z',
  kind: 'folder',
  permissions: [GRANT],
};

/**
 * Restores a snapshot that reaches every write: a small and a large file below a nested path, each
 * with a grant and a link, and a shared folder created only by the folder pass.
 */
async function restore_into_target(): Promise<DriveRestoreCall[]> {
  const entries = [
    file('small', SMALL, '/Projects/Plans'),
    file('large', LARGE, '/Projects'),
    SHARED_FOLDER,
  ];
  const store = in_memory_tenant_context(TENANT);
  store.set_raw('onedrive/data/small', store.ctx.encrypt(SMALL, 'onedrive/data/small'));
  store.set_raw('onedrive/data/large', store.ctx.encrypt(LARGE, 'onedrive/data/large'));
  const manifest = {
    id: 'm-1',
    tenant_id: TENANT,
    snapshot_id: 'snap-1',
    owner_id: SOURCE,
    created_at: new Date('2026-11-01T00:00:00.000Z'),
    total_files: 2,
    total_size_bytes: SMALL.length + LARGE.length,
    entries,
  } as OneDriveSnapshotManifest;
  const manifests = {
    find_by_snapshot: vi.fn().mockResolvedValue(manifest),
    list_readable_snapshots_by_owner: vi.fn().mockResolvedValue(readable_manifests([])),
    ...drive_chain_reads('onedrive'),
  } as unknown as OneDriveManifestRepository;
  const stub = stub_drive_restore_connector([{ drive_id: TARGET_DRIVE, drive_name: 'OneDrive' }]);
  const service = new OneDriveRestoreService(
    tenant_factory_for(store.ctx),
    stub.connector as unknown as OneDriveConnector,
    manifests,
    stub_owner_leases().leases,
  );

  const result = await service.restore_onedrive(TENANT, SOURCE, {
    snapshot_id: 'snap-1',
    target_owner_id: TARGET,
    restore_permissions: true,
  });
  expect(result.errors).toEqual([]);
  expect(result.files_restored).toBe(2);
  expect(result.permissions_applied).toBe(5);
  return stub.calls;
}

describe('OneDrive restore into another owner (issue #1083)', () => {
  let calls: DriveRestoreCall[];

  beforeAll(async () => {
    calls = await restore_into_target();
  });

  it.each(EXPECTED)('sends %s to the target owner and drive', (method, expected) => {
    const sent = calls
      .filter((call) => call.method === method)
      .map(({ method: _method, item_id: _item, ...address }) => address);

    expect(sent.length).toBeGreaterThan(0);
    expect(sent).toEqual(sent.map(() => expected));
  });

  it('shares only items it created in the target drive', () => {
    const shared = calls.filter((call) => call.item_id !== undefined);

    expect(shared.map((call) => call.item_id?.startsWith(`${TARGET_DRIVE}/`))).toEqual(
      shared.map(() => true),
    );
  });

  it('never addresses the source owner or its drive', () => {
    expect(calls.filter((call) => call.owner_id === SOURCE)).toEqual([]);
    expect(calls.filter((call) => call.drive_id === SOURCE_DRIVE)).toEqual([]);
  });
});
