import 'reflect-metadata';

import { vi } from 'vitest';
import type {
  SharePointBackupResult,
  SharePointDeltaCursor,
  SharePointFileVersion,
  SharePointSnapshotManifest,
} from '@wisecom/atlas-types';
import { tenant_factory_for } from '@wisecom/atlas-types/testing/tenant-context/stub-tenant-context-factory';
import {
  stub_drive_stores,
  stub_graph_drive,
} from '@wisecom/atlas-types/testing/drive/stub-drive-backup-rig';
import { stub_drive_version_download } from '@wisecom/atlas-types/testing/drive/stub-drive-version-download';
import { stub_owner_leases } from '@wisecom/atlas-types/testing/stub-owner-leases';

import { SharePointBackupService } from '@/services/backup/backup.service';

export const SITE = 'contoso.sharepoint.com,site-guid,web-guid';
export const FILE_ID = 'id-Report.docx';
export const T0 = new Date('2026-03-01T00:00:00Z');
export const HOUR_MS = 60 * 60 * 1000;

export const VERSIONS: SharePointFileVersion[] = [
  { version_id: '2.0', last_modified_at: '2026-02-01T00:00:00Z', size_bytes: 20 },
  { version_id: '1.0', last_modified_at: '2026-01-01T00:00:00Z', size_bytes: 10 },
];
export const COMPLETE_WATERMARK = {
  last_modified_at: '2026-02-01T00:00:00Z',
  version_ids: ['2.0'],
};

export function not_found(): Error {
  return Object.assign(new Error('Not Found'), { statusCode: 404 });
}

/** A backup service over one stub drive, with its version reads spied on. */
export function harness() {
  const drive = stub_graph_drive('library-documents');
  const stores = stub_drive_stores<SharePointSnapshotManifest, SharePointDeltaCursor>(
    'sharepoint',
    SITE,
  );
  const connector = {
    list_document_libraries: async () => [{ drive_id: drive.drive_id, drive_name: 'Documents' }],
    fetch_delta: async (_drive: unknown, link?: string) => drive.delta(link),
    // The failed-items list and the pending revisit read a file by id; answer with its live state.
    fetch_item_by_id: vi.fn(async (_drive: unknown, item_id: string) =>
      drive.delta().items.find((item) => item.item_id === item_id),
    ),
    download_file_content: async (item: { item_id: string; etag?: string }) =>
      Buffer.from(`${item.item_id}:${item.etag}`),
    list_file_versions: vi.fn(async () => VERSIONS),
    download_file_version: vi.fn(stub_drive_version_download()),
  };
  const save_cursor = vi.fn(stores.save_cursor);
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
    { load: stores.load_cursor, save: save_cursor } as never,
    stub_owner_leases().leases,
  );
  const run = (force_full = false): Promise<SharePointBackupResult> =>
    service.backup_site('tenant-1', SITE, { force_full });
  const cursor = (): SharePointDeltaCursor | undefined => stores.saved_cursors.at(-1);
  const downloaded = (): string[] =>
    connector.download_file_version.mock.calls.map((call) => call[2]);
  return { drive, stores, connector, save_cursor, run, cursor, downloaded };
}
