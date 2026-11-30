import { throw_if_storage_full } from '@wisecom/atlas-core/services/shared/storage-full';
import { logger } from '@wisecom/atlas-core/utils/logger';
import type { FailedItemLedger } from '@wisecom/atlas-core/services/shared/failed-item-ledger';
import type { PackageReport } from '@wisecom/atlas-core/services/shared/package-item-reporter';
import { emit_operation_progress } from '@wisecom/atlas-core/services/shared/operation-progress';
import type {
  SharePointBackupOptions,
  SharePointDeltaCursor,
  SharePointDocumentLibrary,
  SharePointFileVersionRecord,
  SharePointManifestEntry,
  SharePointSiteConnector,
  TenantContext,
} from '@wisecom/atlas-types';
import { process_single_library } from '@/services/backup/backup-library-processor';
import type {
  FileTrackingState,
  VersionStatsState,
} from '@/services/backup/library-item-processor';
import type { RunVersionCollector } from '@/services/versioning/version-sync';
import type { DriveRecrawl } from '@wisecom/atlas-drive/backup/recrawl-tombstones';
import { append_all } from '@wisecom/atlas-core/utils/append-all';
import type { DriveItemMetadataCapture } from '@wisecom/atlas-drive/backup/item-metadata-capture';

export interface SharePointLibraryScanResult {
  entries: SharePointManifestEntry[];
  files_stored: number;
  files_deduplicated: number;
  deleted_items: number;
  errors: string[];
  failed_items: FailedItemLedger;
  version_stats: VersionStatsState;
  /** Version rows captured during this run, per file id; written as one index object at finalize time. */
  version_rows: Map<string, SharePointFileVersionRecord[]>;
  package_reports: PackageReport[];
  libraries_scanned: number;
  items_processed: number;
  /** Files walked this run, stored or failed; folders, the library root, and deletions are excluded. */
  files_processed: number;
  interrupted: boolean;
  /** Libraries whose full enumeration finished this run, for the re-crawl tombstones. */
  recrawls: DriveRecrawl[];
}

interface SharePointLibraryScanParams {
  connector: SharePointSiteConnector;
  versions: RunVersionCollector;
  tenant_id: string;
  site_id: string;
  snapshot_id: string;
  libraries: readonly SharePointDocumentLibrary[];
  options: SharePointBackupOptions;
  previous_cursor: SharePointDeltaCursor | undefined;
  tracking: FileTrackingState;
  delta_link_by_drive: Record<string, string>;
  ctx: TenantContext;
  initial_failed_items: FailedItemLedger;
  /** The run's metadata capture; absent reads metadata without carrying blobs forward. */
  capture?: DriveItemMetadataCapture;
}

/** Scans libraries sequentially and stops at a safe item boundary. */
export async function scan_all_libraries({
  connector,
  versions,
  tenant_id,
  site_id,
  snapshot_id,
  libraries,
  options,
  previous_cursor,
  tracking,
  delta_link_by_drive,
  ctx,
  initial_failed_items,
  capture,
}: SharePointLibraryScanParams): Promise<SharePointLibraryScanResult> {
  // No index read here: version dedup rides on the delta cursor watermarks the
  // caller already loaded (issue #161).
  const result: SharePointLibraryScanResult = {
    entries: [],
    files_stored: 0,
    files_deduplicated: 0,
    deleted_items: 0,
    errors: [],
    failed_items: initial_failed_items,
    version_stats: {
      total_versions_stored: 0,
      total_versions_unavailable: 0,
      total_versions_failed: 0,
    },
    package_reports: [],
    libraries_scanned: 0,
    items_processed: 0,
    files_processed: 0,
    interrupted: false,
    version_rows: versions.rows,
    recrawls: [],
  };

  for (const library of libraries) {
    if (options.should_interrupt?.() === true) {
      result.interrupted = true;
      break;
    }
    result.libraries_scanned++;
    try {
      const library_result = await process_single_library(
        connector,
        versions,
        tenant_id,
        site_id,
        snapshot_id,
        library,
        options,
        previous_cursor,
        tracking,
        delta_link_by_drive,
        ctx,
        result.version_stats,
        result.failed_items,
        (item) => {
          result.items_processed++;
          if (item.kind === 'file' && !item.deleted) result.files_processed++;
          emit_operation_progress(options, {
            operation: 'backup',
            workload: 'sharepoint',
            phase: 'processing',
            processed: result.items_processed,
            current: item.file_name,
          });
        },
        capture,
      );

      result.failed_items = library_result.failed_items;
      result.package_reports.push(library_result.package_report);
      append_all(result.entries, library_result.entries);
      result.files_stored += library_result.files_stored;
      result.files_deduplicated += library_result.files_deduplicated;
      result.deleted_items += library_result.deleted_items;
      if (library_result.recrawl) result.recrawls.push(library_result.recrawl);
      if (library_result.interrupted) {
        result.interrupted = true;
        break;
      }
    } catch (err) {
      throw_if_storage_full(err);
      // A Graph call cut short by cancellation is the run stopping, not the library failing. The
      // library keeps its old delta link either way (issue #673).
      if (options.abort_signal?.aborted === true) {
        result.interrupted = true;
        break;
      }
      const reason = err instanceof Error ? err.message : String(err);
      logger.error(`Library ${library.drive_id} failed: ${reason}`);
      result.errors.push(`Library ${library.drive_name} (${library.drive_id}): ${reason}`);
    }
  }

  return result;
}
