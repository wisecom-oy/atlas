import { throw_if_storage_full } from '@wisecom/atlas-core/services/shared/error-classification/storage-full';
import { logger } from '@wisecom/atlas-core/utils/logger';
import type { FailedItemLedger } from '@wisecom/atlas-core/services/shared/backup-item-tracking/failed-item-ledger';
import type { PackageReport } from '@wisecom/atlas-drive/backup/run-outcome/package-item-reporter';
import { emit_operation_progress } from '@wisecom/atlas-core/services/shared/run-lifecycle/operation-progress';
import type {
  SharePointDocumentLibrary,
  SharePointFileVersionRecord,
  SharePointManifestEntry,
} from '@wisecom/atlas-types';
import { process_single_library } from '@/services/backup/backup-library-processor';
import type { VersionStatsState } from '@/services/backup/library-item-processor';
import type { SiteBackupRun } from '@/services/backup/site-backup-run';
import type { DriveRecrawl } from '@wisecom/atlas-drive/backup/delta-scan/recrawl-tombstones';
import { append_all } from '@wisecom/atlas-core/utils/append-all';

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

/** Scans libraries sequentially and stops at a safe item boundary. */
export async function scan_all_libraries(
  run: SiteBackupRun,
  libraries: readonly SharePointDocumentLibrary[],
  initial_failed_items: FailedItemLedger,
): Promise<SharePointLibraryScanResult> {
  const { options } = run;
  // No index read here: version dedup rides on the delta cursor watermarks the
  // caller already loaded (issue #161).
  const result: SharePointLibraryScanResult = {
    entries: [],
    files_stored: 0,
    files_deduplicated: 0,
    deleted_items: 0,
    errors: [],
    failed_items: initial_failed_items,
    version_stats: run.version_stats,
    package_reports: [],
    libraries_scanned: 0,
    items_processed: 0,
    files_processed: 0,
    interrupted: false,
    version_rows: run.versions.rows,
    recrawls: [],
  };

  for (const library of libraries) {
    if (options.should_interrupt?.() === true) {
      result.interrupted = true;
      break;
    }
    result.libraries_scanned++;
    // A library that throws loses its entries and keeps its old delta link, so the replay must see
    // its items as unrecorded. Tracking written before the throw would make the replay skip them for
    // good (issue #1157), as on OneDrive (issue #433).
    const tracking_before = structuredClone(run.tracking);
    try {
      const library_result = await process_single_library(
        run,
        library,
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
      Object.assign(run.tracking, tracking_before);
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
