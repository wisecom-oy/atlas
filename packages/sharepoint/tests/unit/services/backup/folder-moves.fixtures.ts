import 'reflect-metadata';

import { vi } from 'vitest';
import type {
  SharePointBackupOptions,
  SharePointBackupResult,
  SharePointDeltaCursor,
  SharePointManifestEntry,
  SharePointSnapshotManifest,
} from '@wisecom/atlas-types';
import { fold_drive_snapshot_chain } from '@wisecom/atlas-drive/shared/snapshot-chain/snapshot-chain-fold';
import { stub_drive_stores } from '@wisecom/atlas-types/testing/drive/stub-drive-backup-rig';
import { stub_folder_color_reader } from '@wisecom/atlas-types/testing/drive/stub-folder-color-reader';
import {
  stub_folder_tree_drive,
  type StubFolderTreeDrive,
} from '@wisecom/atlas-types/testing/drive/stub-folder-tree-drive';
import { drive_chain_reads } from '@wisecom/atlas-types/testing/snapshot-manifests/stub-drive-manifest-chain';
import { stub_owner_leases } from '@wisecom/atlas-types/testing/stub-owner-leases';
import { tenant_factory_for } from '@wisecom/atlas-types/testing/tenant-context/stub-tenant-context-factory';

import { SharePointBackupService } from '@/services/backup/backup.service';

const SITE = 'contoso.sharepoint.com,site-guid,web-guid';

/** A SharePoint backup service over folder tree libraries, with in-memory manifests and cursors. */
export function folder_move_harness(drives: StubFolderTreeDrive[] = [stub_folder_tree_drive()]) {
  const stores = stub_drive_stores<SharePointSnapshotManifest, SharePointDeltaCursor>(
    'sharepoint',
    SITE,
  );
  const drive_of = (drive_id: string): StubFolderTreeDrive =>
    drives.find((drive) => drive.drive_id === drive_id)!;
  const download_file_content = vi.fn(async (item: { item_id: string; etag?: string }) =>
    Buffer.from(`${item.item_id}:${item.etag}`),
  );
  const connector = {
    ...stub_folder_color_reader().connector,
    fetch_item_permissions: async () => new Map(),
    list_document_libraries: async () =>
      drives.map(({ drive_id }) => ({ drive_id, drive_name: `Library ${drive_id}` })),
    fetch_delta: async ({ drive_id }: { drive_id: string }, link?: string) =>
      drive_of(drive_id).delta(link),
    fetch_item_by_id: async ({ drive_id }: { drive_id: string }, item_id: string) =>
      drive_of(drive_id).read(item_id),
    download_file_content,
    list_file_versions: async () => [],
  };
  const unreadable_keys: string[] = [];
  const service = new SharePointBackupService(
    tenant_factory_for(stores.ctx),
    connector as never,
    {
      ...drive_chain_reads('sharepoint'),
      save: stores.save_manifest,
      find_by_snapshot: async (_ctx: unknown, _site: string, snapshot_id: string) =>
        stores.stored_manifests().find((manifest) => manifest.snapshot_id === snapshot_id),
      find_latest_readable: stores.find_latest_readable,
      list_readable_snapshots_by_site: async () => ({
        ...(await stores.list_readable_snapshots()),
        unreadable_keys,
      }),
    } as never,
    {
      load_version_watermarks: stores.load_version_watermarks,
      write_run_index: stores.write_run_index,
    } as never,
    { load: stores.load_cursor, save: stores.save_cursor } as never,
    stub_owner_leases().leases,
  );
  const run = async (options: SharePointBackupOptions = {}): Promise<SharePointBackupResult> => {
    // Snapshot order is the manifests' creation time, so two runs must not share a millisecond.
    await new Promise((resolve) => setTimeout(resolve, 2));
    download_file_content.mockClear();
    return service.backup_site('tenant-1', SITE, options);
  };
  /** The newest state of every item over all snapshots, as a restore of the newest one reads it. */
  const folded = (): SharePointManifestEntry[] =>
    fold_drive_snapshot_chain(stores.stored_manifests().reverse()).map(({ entry }) => entry);
  return {
    drive: drives[0]!,
    stores,
    run,
    unreadable_keys,
    download_file_content,
    folded,
    /** Full paths of the live files in the newest snapshot, sorted. */
    live_paths: (): string[] => live_paths(folded()),
    downloaded: (): string[] => download_file_content.mock.calls.map(([item]) => item.item_id),
  };
}

function live_paths(entries: readonly SharePointManifestEntry[]): string[] {
  return entries
    .filter((entry) => entry.change_type !== 'deleted' && entry.kind !== 'folder')
    .map((entry) => `${entry.parent_path === '/' ? '' : entry.parent_path}/${entry.file_name}`)
    .sort();
}
