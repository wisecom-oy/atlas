import 'reflect-metadata';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  load_drive_chain_entries,
  restorable_entries,
} from '@wisecom/atlas-drive/shared/snapshot-chain/manifest-chain';
import { ObjectLockRetainedError } from '@wisecom/atlas-types';
import { stub_graph_drive } from '@wisecom/atlas-types/testing/drive/stub-drive-backup-rig';
import { stub_drive_version_download } from '@wisecom/atlas-types/testing/drive/stub-drive-version-download';
import { stub_owner_leases } from '@wisecom/atlas-types/testing/stub-owner-leases';
import {
  ALL_ITEMS,
  back_up_after_killed_erasures,
  back_up_with_retained_head,
} from '@wisecom/atlas-types/testing/tenant-context/erased-owner-drill';
import { versioned_tenant_bucket } from '@wisecom/atlas-types/testing/tenant-context/versioned-tenant-bucket';
import { S3SharePointDeltaCursorRepository } from '@/adapters/s3-sharepoint-delta-cursor-repository.adapter';
import { S3SharePointFileVersionIndexRepository } from '@/adapters/s3-sharepoint-file-version-index-repository.adapter';
import { S3SharePointManifestRepository } from '@/adapters/s3-sharepoint-manifest-repository.adapter';
import { SharePointBackupService } from '@/services/backup/backup.service';
import { SharePointDeletionService } from '@/services/deletion/deletion.service';
import { sharepoint_manifest_lookup } from '@/services/shared/manifest-lookup';
import { SharePointStatusService } from '@/services/status/status.service';
import { VERSIONS } from './version-capture.fixtures';

/**
 * Issue #1154: Object Lock kept the head manifest through a site deletion. A backup that then
 * trusted what outlived the deletion left out every file only the erased manifests recorded.
 */
const TENANT = 'tenant-test';
const SITE = 'contoso.sharepoint.com,site-guid,web-guid';

function rig() {
  const bucket = versioned_tenant_bucket(TENANT);
  const drive = stub_graph_drive();
  const versions = [...VERSIONS];
  const connector = {
    list_document_libraries: async () => [{ drive_id: drive.drive_id, drive_name: 'Documents' }],
    fetch_delta: async (_drive: unknown, link?: string) => drive.delta(link),
    fetch_item_by_id: vi.fn(),
    download_file_content: async (item: { item_id: string; etag?: string }) =>
      Buffer.from(`${item.item_id}:${item.etag}`),
    list_file_versions: async () => versions,
    download_file_version: stub_drive_version_download(),
  } as never;
  const manifests = new S3SharePointManifestRepository();
  const indexes = new S3SharePointFileVersionIndexRepository();
  const cursors = new S3SharePointDeltaCursorRepository();
  const { leases } = stub_owner_leases();
  const { factory } = bucket;
  const backups = new SharePointBackupService(
    factory,
    connector,
    manifests,
    indexes,
    cursors,
    leases,
  );
  const deletion = new SharePointDeletionService(factory, manifests, leases);
  const status = new SharePointStatusService(factory, connector, manifests, cursors);
  return {
    bucket,
    links: drive.requested_links,
    versions,
    add_item: (id: string) => drive.put_file(id),
    back_up: async (force_full = false) => {
      vi.advanceTimersByTime(1000);
      const result = await backups.backup_site(TENANT, SITE, { force_full });
      return result.snapshot?.snapshot_id;
    },
    erase: () => deletion.delete_site_data(TENANT, SITE),
    delete_snapshot: (id: string) => deletion.delete_snapshot(TENANT, SITE, id),
    status: () => status.check_sharepoint_status(TENANT, SITE),
    restorable: async () => {
      const { manifest } = await manifests.find_latest_readable(bucket.ctx, SITE);
      if (manifest === undefined) return [];
      const lookup = sharepoint_manifest_lookup(manifests);
      const chain = await load_drive_chain_entries(lookup, bucket.ctx, SITE, manifest.snapshot_id);
      const found: string[] = [];
      for (const entry of restorable_entries(chain.entries)) {
        if (await bucket.storage.exists(entry.storage_key ?? '')) found.push(entry.file_name);
      }
      return found.sort();
    },
    /** Every older version a restore can read, as `file@version`. */
    restorable_versions: async () => {
      const listing = await indexes.list_readable_by_site(bucket.ctx, SITE);
      const found = new Set<string>();
      for (const index of listing.indexes) {
        for (const row of index.versions) {
          const stored = await bucket.storage.exists(row.storage_key ?? '');
          if (stored) found.add(`${index.file_id.replace('id-', '')}@${row.version_id}`);
        }
      }
      return [...found].sort();
    },
  };
}

// Snapshots are ordered by the time in their id, so every run gets a second of its own.
beforeEach(() => vi.useFakeTimers({ toFake: ['Date'] }));
afterEach(() => vi.useRealTimers());

describe('a SharePoint backup after a site deletion that kept the head manifest', () => {
  it('reads every library in full, and its snapshot restores every file', async () => {
    const h = rig();
    await back_up_with_retained_head(h);
    expect(await h.erase()).toMatchObject({ retained_manifests: 1, deleted_manifests: 1 });

    expect(await h.back_up()).toBeDefined();

    expect(h.links.at(-1)).toBeUndefined();
    expect(await h.restorable()).toEqual(ALL_ITEMS);
  });

  it('captures again the older versions of a file whose content the lock kept', async () => {
    const h = rig();
    h.add_item('a');
    await h.back_up();
    h.versions.unshift({
      version_id: '3.0',
      last_modified_at: '2026-02-15T00:00:00Z',
      size_bytes: 30,
    });
    // Changes the file, so the locked run stores its content and only its newest version.
    h.add_item('a');
    await h.bucket.retain_run(new ObjectLockRetainedError('locked'), () => h.back_up());
    await h.erase();
    expect(await h.restorable_versions()).not.toContain('a@1.0');

    await h.back_up();

    expect(await h.restorable_versions()).toEqual(
      expect.arrayContaining(['a@1.0', 'a@2.0', 'a@3.0']),
    );
  });

  it('resumes again on the run after the full one', async () => {
    const h = rig();
    await back_up_with_retained_head(h);
    await h.erase();
    await h.back_up();

    expect(await h.back_up()).toBeUndefined();

    expect(h.links.at(-1)).toBe('link:4');
  });

  it('reads in full again when the snapshot written after the deletion is deleted', async () => {
    const h = rig();
    await back_up_with_retained_head(h);
    await h.erase();
    await h.delete_snapshot((await h.back_up()) ?? '');

    await h.back_up();

    expect(await h.restorable()).toEqual(ALL_ITEMS);
  });

  it('restores every file after a deletion killed at any write', async () => {
    const runs = await back_up_after_killed_erasures(rig);

    expect(runs.length).toBeGreaterThan(3);
    expect(runs.filter((run) => run.restorable.join() !== ALL_ITEMS.join())).toEqual([]);
  });

  it('reports the library as not backed up until that backup ran', async () => {
    const h = rig();
    await back_up_with_retained_head(h);
    await h.erase();

    expect((await h.status()).is_up_to_date).toBe(false);
    await h.back_up();
    expect((await h.status()).is_up_to_date).toBe(true);
  });
});
