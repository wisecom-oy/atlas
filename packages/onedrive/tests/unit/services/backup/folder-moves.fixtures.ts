import 'reflect-metadata';

import { vi } from 'vitest';
import type {
  OneDriveBackupOptions,
  OneDriveBackupResult,
  OneDriveDeltaCursor,
  OneDriveManifestEntry,
  OneDriveSnapshotManifest,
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

import { OneDriveBackupService } from '@/services/backup/backup.service';

const OWNER = '00000000-0000-0000-0000-00000000abcd';

/** A OneDrive backup service over folder tree drives, with in-memory manifests and cursors. */
export function folder_move_harness(drives: StubFolderTreeDrive[] = [stub_folder_tree_drive()]) {
  const stores = stub_drive_stores<OneDriveSnapshotManifest, OneDriveDeltaCursor>(
    'onedrive',
    OWNER,
  );
  const drive_of = (drive_id: string): StubFolderTreeDrive =>
    drives.find((drive) => drive.drive_id === drive_id)!;
  const download_file_content = vi.fn(async (item: { item_id: string; etag?: string }) =>
    Buffer.from(`${item.item_id}:${item.etag}`),
  );
  const connector = {
    ...stub_folder_color_reader().connector,
    fetch_item_permissions: async () => new Map(),
    list_drives: async () =>
      drives.map(({ drive_id }) => ({ drive_id, drive_name: `Drive ${drive_id}` })),
    fetch_delta: async ({ drive_id }: { drive_id: string }, link?: string) =>
      drive_of(drive_id).delta(link),
    fetch_item_by_id: async ({ drive_id }: { drive_id: string }, item_id: string) =>
      drive_of(drive_id).read(item_id),
    download_file_content,
    list_file_versions: async () => [],
  };
  const unreadable_keys: string[] = [];
  const service = new OneDriveBackupService(
    tenant_factory_for(stores.ctx),
    connector as never,
    {
      ...drive_chain_reads('onedrive'),
      save: stores.save_manifest,
      find_by_snapshot: async (_ctx: unknown, _owner: string, snapshot_id: string) =>
        stores.stored_manifests().find((manifest) => manifest.snapshot_id === snapshot_id),
      find_latest_readable: stores.find_latest_readable,
      list_readable_snapshots_by_owner: async () => ({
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
  const run = async (options: OneDriveBackupOptions = {}): Promise<OneDriveBackupResult> => {
    // Snapshot order is the manifests' creation time, so two runs must not share a millisecond.
    await new Promise((resolve) => setTimeout(resolve, 2));
    download_file_content.mockClear();
    return service.backup_onedrive('tenant-1', OWNER, options);
  };
  /** The newest state of every item over all snapshots, as a restore of the newest one reads it. */
  const folded = (): OneDriveManifestEntry[] =>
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

function live_paths(entries: readonly OneDriveManifestEntry[]): string[] {
  return entries
    .filter((entry) => entry.change_type !== 'deleted' && entry.kind !== 'folder')
    .map((entry) => `${entry.parent_path === '/' ? '' : entry.parent_path}/${entry.file_name}`)
    .sort();
}
