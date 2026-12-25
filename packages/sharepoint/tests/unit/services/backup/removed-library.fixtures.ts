import 'reflect-metadata';

import type {
  SharePointBackupOptions,
  SharePointBackupResult,
  SharePointDeltaCursor,
  SharePointDocumentLibrary,
  SharePointSnapshotManifest,
} from '@wisecom/atlas-types';
import { tenant_factory_for } from '@wisecom/atlas-types/testing/tenant-context/stub-tenant-context-factory';
import {
  stub_drive_stores,
  stub_graph_drive,
  type StubDriveItem,
  type StubGraphDrive,
} from '@wisecom/atlas-types/testing/drive/stub-drive-backup-rig';
import { stub_owner_leases } from '@wisecom/atlas-types/testing/stub-owner-leases';
import { SharePointBackupService } from '@/services/backup/backup.service';

export const SITE = 'contoso.sharepoint.com,site-guid,web-guid';

/** A document library as Graph holds it: its content, its name, and how Graph answers for it. */
export interface StubLibrary {
  readonly drive: StubGraphDrive;
  name: string;
  /** False leaves the library out of the site's listing. */
  listed: boolean;
  /** False once the library is gone: reading it by id answers "not found". */
  exists: boolean;
}

/** A site whose libraries can be deleted, hidden, renamed and brought back between backups. */
export function site_harness(...names: string[]) {
  const libraries: StubLibrary[] = [];
  const add_library = (drive_id: string, name: string): StubLibrary => {
    const library = { drive: stub_graph_drive(drive_id), name, listed: true, exists: true };
    libraries.push(library);
    return library;
  };
  for (const name of names) add_library(`drive-${name}`, name);
  const stores = stub_drive_stores<SharePointSnapshotManifest, SharePointDeltaCursor>(
    'sharepoint',
    SITE,
  );
  const faults: { listing?: Error; existence?: Error; download_of?: string } = {};
  const probed: string[] = [];
  const library_of = (drive_id: string): StubLibrary =>
    libraries.find((library) => library.drive.drive_id === drive_id)!;
  const connector = {
    list_document_libraries: async (): Promise<SharePointDocumentLibrary[]> => {
      if (faults.listing) throw faults.listing;
      return libraries
        .filter((library) => library.exists && library.listed)
        .map(({ drive, name }) => ({ drive_id: drive.drive_id, drive_name: name }));
    },
    document_library_exists: async ({ drive_id }: { drive_id: string }): Promise<boolean> => {
      probed.push(drive_id);
      if (faults.existence) throw faults.existence;
      return library_of(drive_id).exists;
    },
    fetch_delta: async (ref: { drive_id: string }, link?: string) =>
      library_of(ref.drive_id).drive.delta(link),
    fetch_item_by_id: async () => undefined,
    download_file_content: async (item: StubDriveItem) => {
      if (item.file_name === faults.download_of) throw new Error('broken download');
      return Buffer.from(`${item.item_id}:${item.etag}`);
    },
    list_file_versions: async () => [],
  };
  const service = new SharePointBackupService(
    tenant_factory_for(stores.ctx),
    connector as never,
    {
      save: stores.save_manifest,
      find_latest_readable: stores.find_latest_readable,
      list_readable_snapshots_by_site: stores.list_readable_snapshots,
    } as never,
    {
      load_version_watermarks: stores.load_version_watermarks,
      write_run_index: stores.write_run_index,
    } as never,
    { load: stores.load_cursor, save: stores.save_cursor } as never,
    stub_owner_leases().leases,
  );
  const run = async (options: SharePointBackupOptions = {}): Promise<SharePointBackupResult> => {
    // Snapshots are ordered by their creation time, which has millisecond precision.
    await new Promise((resolve) => setTimeout(resolve, 2));
    return await service.backup_site('tenant-1', SITE, options);
  };
  const library = (name: string): StubLibrary => libraries.find((l) => l.name === name)!;
  return { library, add_library, stores, faults, probed, run };
}

/** The files a run recorded as deleted, by name. */
export function tombstones_of(result: SharePointBackupResult): string[] {
  return (result.snapshot?.entries ?? [])
    .filter((entry) => entry.change_type === 'deleted')
    .map((entry) => entry.file_name);
}

/** The files a restore of the newest snapshot would write, by name. */
export function live_files(harness: ReturnType<typeof site_harness>): string[] {
  const newest = new Map<string, { file_name: string; change_type: string }>();
  for (const { entries } of harness.stores.stored_manifests()) {
    for (const entry of entries) newest.set(entry.file_id, entry);
  }
  return [...newest.values()]
    .filter((entry) => entry.change_type !== 'deleted')
    .map((entry) => entry.file_name)
    .sort();
}
