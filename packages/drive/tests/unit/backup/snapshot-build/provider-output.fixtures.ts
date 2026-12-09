import type { DriveDeltaItem, DriveFileVersionRecord, DriveManifestEntry } from '@/drive-ports';
import type { DriveOwnerSegment } from '@/backup/snapshot-build/owner-segment';
import type { DriveCursorTracking } from '@/backup/snapshot-build/saved-delta-cursor';
import type { ManifestObjectLockPolicy } from '@wisecom/atlas-types';

// The JSON strings below are what the OneDrive and SharePoint `backup-builders.ts` wrote for these
// inputs before #1070 moved their common part here. Stored manifests and cursors are compared as
// JSON, so the shared builders must reproduce them key for key.

/** The instant the builders stamp `backup_at` and `updated_at` with under fake timers. */
export const BUILD_TIME = new Date('2025-03-15T10:00:00Z');

export const ONEDRIVE_OWNER: DriveOwnerSegment<{ owner_id: string }> = {
  id: 'owner-1',
  field: { owner_id: 'owner-1' },
};

export const SHAREPOINT_SITE: DriveOwnerSegment<{ site_id: string }> = {
  id: 'site-1',
  field: { site_id: 'site-1' },
};

export const OBJECT_LOCK: ManifestObjectLockPolicy = {
  requested: { mode: 'GOVERNANCE', retention_days: 7 },
  effective: { mode: 'GOVERNANCE', retain_until: '2025-03-22T10:00:00.000Z' },
};

/** A file item carrying every optional descriptive field, under the given parent path. */
export function described_item(parent_path: string): DriveDeltaItem {
  return {
    item_id: 'item-1',
    drive_id: 'drive-1',
    file_name: 'report.docx',
    parent_path,
    size_bytes: 2048,
    kind: 'file',
    deleted: false,
    web_url: 'https://example.invalid/report.docx',
    last_modified_at: '2025-03-01T00:00:00Z',
    etag: 'e1',
    file_system_info: { created_at: '2025-01-01T00:00:00Z' },
    created_by: { display_name: 'Creator' },
    last_modified_by: { display_name: 'Editor' },
  };
}

/** Tracking maps holding one file, in the order both providers build them. */
export function one_file_tracking(parent_path: string): DriveCursorTracking {
  return {
    previous_path_by_file_id: { 'item-1': parent_path },
    previous_name_by_file_id: { 'item-1': 'report.docx' },
    previous_etag_by_file_id: { 'item-1': 'e1' },
    previous_kind_by_file_id: { 'item-1': 'file' },
    permission_digest_by_item_id: { 'item-1': 'd1' },
    folder_color_by_item_id: {},
  };
}

/** The run state a cursor records: one delta link and one watermark. */
export const CURSOR_PROGRESS = {
  delta_link_by_drive: { 'drive-1': 'link-1' },
  versions: { watermarks: { 'item-1': 'w1' }, pending: {} },
};

/** A historical version row the run downloaded for `item-1`. */
export function earlier_version_row(parent_path: string): DriveFileVersionRecord {
  return {
    snapshot_id: 'snap-0',
    backup_at: '2025-03-14T10:00:00.000Z',
    drive_id: 'drive-1',
    file_name: 'report.docx',
    parent_path,
    version_id: 'v1',
    size_bytes: 1024,
    change_type: 'updated',
  };
}

/** A minimal entry of the given kind and change, for counting and filtering tests. */
export function plain_entry(
  file_id: string,
  overrides: Partial<DriveManifestEntry> = {},
): DriveManifestEntry {
  return {
    file_id,
    drive_id: 'drive-1',
    file_name: `${file_id}.txt`,
    parent_path: '/',
    size_bytes: 100,
    backup_at: '2025-03-15T10:00:00.000Z',
    change_type: 'created',
    ...overrides,
  };
}

const ITEM_TAIL =
  '"web_url":"https://example.invalid/report.docx","last_modified_at":"2025-03-01T00:00:00Z","etag":"e1","file_system_info":{"created_at":"2025-01-01T00:00:00Z"},"created_by":{"display_name":"Creator"},"last_modified_by":{"display_name":"Editor"}';

export const ONEDRIVE_DELETED_ENTRY_JSON = `{"file_id":"item-1","drive_id":"drive-1","file_name":"report.docx","parent_path":"/Documents","size_bytes":2048,"backup_at":"2025-03-15T10:00:00.000Z","change_type":"deleted",${ITEM_TAIL}}`;

export const ONEDRIVE_STORED_ENTRY_JSON = `{"file_id":"item-1","drive_id":"drive-1","file_name":"report.docx","parent_path":"/Documents","size_bytes":2048,"storage_key":"key-1","checksum":"sum-1","backup_at":"2025-03-15T10:00:00.000Z","change_type":"created",${ITEM_TAIL}}`;

export const SHAREPOINT_DELETED_ENTRY_JSON = `{"file_id":"item-1","drive_id":"drive-1","library_name":"Documents","file_name":"report.docx","parent_path":"/Shared Documents","size_bytes":2048,"backup_at":"2025-03-15T10:00:00.000Z","change_type":"deleted",${ITEM_TAIL}}`;

export const SHAREPOINT_STORED_ENTRY_JSON = `{"file_id":"item-1","drive_id":"drive-1","library_name":"Documents","file_name":"report.docx","parent_path":"/Shared Documents","size_bytes":2048,"storage_key":"key-1","checksum":"sum-1","backup_at":"2025-03-15T10:00:00.000Z","change_type":"created",${ITEM_TAIL}}`;

const LOCK_JSON =
  '"object_lock":{"requested":{"mode":"GOVERNANCE","retention_days":7},"effective":{"mode":"GOVERNANCE","retain_until":"2025-03-22T10:00:00.000Z"}}';

export const ONEDRIVE_MANIFEST_JSON = `{"id":"owner-1-snap-1","tenant_id":"t1","owner_id":"owner-1","owner_email":"owner@example.invalid","owner_display_name":"Owner","snapshot_id":"snap-1","created_at":"2025-03-15T09:00:00.000Z","total_files":1,"total_size_bytes":2048,${LOCK_JSON},"entries":[${ONEDRIVE_STORED_ENTRY_JSON}]}`;

export const SHAREPOINT_MANIFEST_JSON = `{"id":"site-1-snap-1","tenant_id":"t1","site_id":"site-1","site_url":"https://example.invalid/sites/team","site_display_name":"Team","snapshot_id":"snap-1","created_at":"2025-03-15T09:00:00.000Z","total_files":1,"total_size_bytes":2048,${LOCK_JSON},"entries":[${SHAREPOINT_STORED_ENTRY_JSON}]}`;

const TRACKING_JSON = (parent_path: string): string =>
  `"previous_path_by_file_id":{"item-1":"${parent_path}"},"previous_name_by_file_id":{"item-1":"report.docx"},"previous_etag_by_file_id":{"item-1":"e1"},"previous_kind_by_file_id":{"item-1":"file"},"permission_digest_by_item_id":{"item-1":"d1"},"folder_color_by_item_id":{}`;

const CURSOR_TAIL =
  '"version_watermark_by_file_id":{"item-1":"w1"},"pending_versions_by_file_id":{},"failed_items":{}';

export const ONEDRIVE_SCOPED_CURSOR_JSON = `{"owner_id":"owner-1","delta_link_by_drive":{"drive-1":"link-1"},${TRACKING_JSON('/Documents')},${CURSOR_TAIL},"folder_scope":"/Projects","updated_at":"2025-03-15T10:00:00.000Z","snapshot_id":"snap-1"}`;

export const ONEDRIVE_WHOLE_DRIVE_CURSOR_JSON = `{"owner_id":"owner-1","delta_link_by_drive":{"drive-1":"link-1"},${TRACKING_JSON('/Documents')},${CURSOR_TAIL},"updated_at":"2025-03-15T10:00:00.000Z","snapshot_id":null}`;

export const SHAREPOINT_CURSOR_JSON = `{"site_id":"site-1","delta_link_by_drive":{"drive-1":"link-1"},${TRACKING_JSON('/Shared Documents')},${CURSOR_TAIL},"updated_at":"2025-03-15T10:00:00.000Z","snapshot_id":"snap-1"}`;
