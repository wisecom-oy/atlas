import { createHash } from 'node:crypto';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type {
  DrivePermission,
  SharePointManifestEntry,
  SharePointManifestRepository,
  SharePointSiteConnector,
  SharePointSnapshotManifest,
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
import { SharePointRestoreService } from '@/services/restore/restore.service';

/**
 * Issue #1083. A restore with `target_site_id` writes into another site's libraries, so every
 * connector call it makes must name the target site and the target's library. The snapshot of
 * `SOURCE` is restored into `TARGET` and each call is checked for where it was addressed. The site
 * travels in a ref's `owner_id`, as it does in `DriveUploadTarget`.
 */

const TENANT = 'tenant-1';
const SOURCE =
  'contoso.sharepoint.com,00000000-0000-0000-0000-00000000aaaa,00000000-0000-0000-0000-00000000aaab';
const TARGET =
  'contoso.sharepoint.com,00000000-0000-0000-0000-00000000beef,00000000-0000-0000-0000-00000000beee';
const SOURCE_DRIVE = 'library-source';
const TARGET_DRIVE = 'library-target';

/** Where a site-level call and a library-level call must be addressed. */
const AT_TARGET = { tenant_id: TENANT, owner_id: TARGET };
const IN_TARGET_DRIVE = { ...AT_TARGET, drive_id: TARGET_DRIVE };

/** Every connector call a restore makes, with where it must be addressed. */
const EXPECTED: [keyof DriveRestoreConnector, Omit<DriveRestoreCall, 'method' | 'item_id'>][] = [
  ['list_document_libraries', AT_TARGET],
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

function file(file_id: string, content: Buffer, parent_path: string): SharePointManifestEntry {
  return {
    file_id,
    drive_id: SOURCE_DRIVE,
    library_name: 'Documents',
    file_name: `${file_id}.bin`,
    parent_path,
    size_bytes: content.length,
    change_type: 'created',
    backup_at: '2026-11-01T00:00:00.000Z',
    storage_key: `sharepoint/data/${file_id}`,
    checksum: sha256(content),
    permissions: [GRANT, LINK],
  };
}

/** A shared folder no file lives under, so only the folder pass creates it. */
const SHARED_FOLDER: SharePointManifestEntry = {
  file_id: 'folder-1',
  drive_id: SOURCE_DRIVE,
  library_name: 'Documents',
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
  store.set_raw('sharepoint/data/small', store.ctx.encrypt(SMALL, 'sharepoint/data/small'));
  store.set_raw('sharepoint/data/large', store.ctx.encrypt(LARGE, 'sharepoint/data/large'));
  const manifest = {
    id: 'm-1',
    tenant_id: TENANT,
    snapshot_id: 'snap-1',
    site_id: SOURCE,
    created_at: new Date('2026-11-01T00:00:00.000Z'),
    total_files: 2,
    total_size_bytes: SMALL.length + LARGE.length,
    entries,
  } as SharePointSnapshotManifest;
  const manifests = {
    find_by_snapshot: vi.fn().mockResolvedValue(manifest),
    list_readable_snapshots_by_site: vi.fn().mockResolvedValue(readable_manifests([])),
    ...drive_chain_reads('sharepoint'),
  } as unknown as SharePointManifestRepository;
  const stub = stub_drive_restore_connector([{ drive_id: TARGET_DRIVE, drive_name: 'Documents' }]);
  const service = new SharePointRestoreService(
    tenant_factory_for(store.ctx),
    stub.connector as unknown as SharePointSiteConnector,
    manifests,
    stub_owner_leases().leases,
  );

  const result = await service.restore_sharepoint(TENANT, SOURCE, {
    snapshot_id: 'snap-1',
    target_site_id: TARGET,
    restore_permissions: true,
  });
  expect(result.errors).toEqual([]);
  expect(result.files_restored).toBe(2);
  expect(result.permissions_applied).toBe(5);
  return stub.calls;
}

describe('SharePoint restore into another site (issue #1083)', () => {
  let calls: DriveRestoreCall[];

  beforeAll(async () => {
    calls = await restore_into_target();
  });

  it.each(EXPECTED)('sends %s to the target site and library', (method, expected) => {
    const sent = calls
      .filter((call) => call.method === method)
      .map(({ method: _method, item_id: _item, ...address }) => address);

    expect(sent.length).toBeGreaterThan(0);
    expect(sent).toEqual(sent.map(() => expected));
  });

  it('shares only items it created in the target library', () => {
    const shared = calls.filter((call) => call.item_id !== undefined);

    expect(shared.map((call) => call.item_id?.startsWith(`${TARGET_DRIVE}/`))).toEqual(
      shared.map(() => true),
    );
  });

  it('never addresses the source site or its library', () => {
    expect(calls.filter((call) => call.owner_id === SOURCE)).toEqual([]);
    expect(calls.filter((call) => call.drive_id === SOURCE_DRIVE)).toEqual([]);
  });
});
