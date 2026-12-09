import type { DriveFileVersionRecord, DriveManifestEntry } from '@/drive-ports';
import type { DriveOwnerSegment } from '@/backup/snapshot-build/owner-segment';
import { records_file_content } from '@/shared/manifest-entries/entry-kind';

/** One file's rows in the run's version index, under the provider's owning-segment field. */
export type DriveRunVersionIndex<TOwner extends object> = { readonly file_id: string } & TOwner & {
    readonly versions: DriveFileVersionRecord[];
  };

/** The version row an entry that recorded file content starts in the file's history. */
function entry_version_row(snapshot_id: string, entry: DriveManifestEntry): DriveFileVersionRecord {
  return {
    snapshot_id,
    backup_at: entry.backup_at,
    drive_id: entry.drive_id,
    file_name: entry.file_name,
    parent_path: entry.parent_path,
    size_bytes: entry.size_bytes,
    change_type: entry.change_type,
    ...(entry.web_url !== undefined ? { web_url: entry.web_url } : {}),
    ...(entry.storage_key !== undefined ? { storage_key: entry.storage_key } : {}),
    ...(entry.checksum !== undefined ? { checksum: entry.checksum } : {}),
    ...(entry.etag !== undefined ? { etag: entry.etag } : {}),
    ...(entry.last_modified_at !== undefined ? { last_modified_at: entry.last_modified_at } : {}),
  };
}

/**
 * Folds manifest entries and version downloads into per-file groups for the run's single index
 * object. Only entries that recorded file content start a row: a folder entry or a sharing-only
 * change has no version of its own.
 */
export function build_drive_run_version_indexes<TOwner extends object>(
  owner: DriveOwnerSegment<TOwner>,
  snapshot_id: string,
  entries: readonly DriveManifestEntry[],
  collected_rows: ReadonlyMap<string, readonly DriveFileVersionRecord[]>,
): DriveRunVersionIndex<TOwner>[] {
  const versions_by_file = new Map<string, DriveFileVersionRecord[]>();
  const add = (file_id: string, record: DriveFileVersionRecord): void => {
    const rows = versions_by_file.get(file_id);
    if (rows) rows.push(record);
    else versions_by_file.set(file_id, [record]);
  };
  for (const entry of entries.filter(records_file_content)) {
    add(entry.file_id, entry_version_row(snapshot_id, entry));
  }
  for (const [file_id, rows] of collected_rows) {
    for (const row of rows) add(file_id, row);
  }
  return [...versions_by_file.entries()].map(([file_id, versions]) => ({
    file_id,
    ...owner.field,
    versions,
  }));
}
