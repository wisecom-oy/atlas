import { is_graph_outage } from '@wisecom/atlas-core/services/shared/graph-traffic/graph-outage-latch';
import { throw_if_storage_full } from '@wisecom/atlas-core/services/shared/error-classification/storage-full';
import type { SharePointDeltaItem } from '@wisecom/atlas-types';
import { AuthError } from '@wisecom/atlas-types';
import { is_active_run_cancelled } from '@wisecom/atlas-core/services/shared/graph-traffic/graph-request-context';
import {
  record_item_failure,
  retryable_items,
  type FailedItemRecord,
} from '@wisecom/atlas-core/services/shared/backup-item-tracking/failed-item-ledger';
import { is_transient_drive_failure } from '@wisecom/atlas-drive/backup/error-classification/transient-download-failure';
import { resolve_retry_read_not_found } from '@wisecom/atlas-drive/backup/error-classification/retry-read-not-found';
import { is_permission_read_failure } from '@wisecom/atlas-drive/backup/metadata-capture/unread-permissions';
import {
  process_item_guarded,
  type FileTrackingState,
  type LibraryProcessingState,
  type ProcessedItemRef,
} from '@/services/backup/library-item-processor';
import type { SiteBackupRun } from '@/services/backup/site-backup-run';

/**
 * Re-fetches items this drive failed on previously, before new delta changes.
 * Delta never re-presents an unchanged item, so the ledger is their only
 * second chance; items past the retry budget are reported but not re-fetched.
 */
export async function retry_failed_items(
  run: SiteBackupRun,
  drive_id: string,
  library_state: LibraryProcessingState,
  on_item_processed?: (item: ProcessedItemRef) => void,
): Promise<boolean> {
  const { should_interrupt, abort_signal } = run.options;
  for (const record of retryable_items(library_state.failed_items, drive_id)) {
    if (should_interrupt?.() === true) return true;
    const item = await refetch_or_record(run, drive_id, record, library_state);

    if (!item) {
      on_item_processed?.({ file_name: record.name, kind: 'file' });
      continue;
    }

    // No successful backup of this item exists, so treat it as new content
    // regardless of stale tracking state: an unchanged etag would otherwise
    // classify as "no change" and leave the item stuck in the ledger. An item
    // listed for its permission read had its content stored, so it keeps its
    // tracking and only its permissions are read again, as on OneDrive (#856).
    if (!is_permission_read_failure(record)) forget_item_tracking(run.tracking, record.item_id);
    try {
      await process_item_guarded(run, item, library_state);
    } catch (err) {
      throw_if_storage_full(err);
      // Cancelled mid-retry: the item keeps the attempt count it already had, and the caller
      // treats the library as interrupted (issue #344).
      if (abort_signal?.aborted !== true) throw err;
      return true;
    }
    on_item_processed?.(item);
  }
  return false;
}

/**
 * Re-reads one ledger item, turning a fetch failure into another ledger entry. A failure outside
 * the file, such as an outage or throttling, spends none of its attempts (issue #857).
 *
 * Unguarded, the throw travelled out of the library processor into the library scan, which
 * recorded a library-level error and dropped every entry the same run had already processed. One
 * flaky fetch cost the whole library its run. The OneDrive twin has always caught it per item
 * (issue #371). A revoked permission is not per-item and still propagates.
 *
 * A "not found" answer keeps the item listed, without spending an attempt, until the deletion is
 * confirmed: one `404` is not proof the file is gone (issue #850). A deletion delta reports in the
 * same run still clears the item when the delta batch is processed.
 *
 * Returns undefined when Graph answered "not found" or the item could not be read, in both cases
 * having updated the ledger itself.
 */
async function refetch_or_record(
  run: Pick<SiteBackupRun, 'connector' | 'tenant_id' | 'site_id'>,
  drive_id: string,
  record: FailedItemRecord,
  library_state: LibraryProcessingState,
): Promise<SharePointDeltaItem | undefined> {
  const { connector, tenant_id, site_id } = run;
  try {
    const item = await connector.fetch_item_by_id(
      { tenant_id, owner_id: site_id, drive_id },
      record.item_id,
    );
    if (item) return item;
    library_state.failed_items = resolve_retry_read_not_found(library_state.failed_items, record);
    return undefined;
  } catch (err) {
    // A fetch cut short by cancellation keeps the attempt count the item already had; the library
    // scan treats the throw as the run stopping (issue #673). A Graph outage fails the library
    // rather than spending the item's attempt (issue #881).
    if (err instanceof AuthError || is_graph_outage(err) || is_active_run_cancelled()) throw err;
    const reason = err instanceof Error ? err.message : String(err);
    library_state.failed_items = record_item_failure(library_state.failed_items, {
      item_id: record.item_id,
      drive_id,
      name: record.name,
      reason: `Retry fetch failed: ${reason}`,
      // An outage or throttling says nothing about the file, so it keeps its attempts (#857).
      consumes_attempt: !is_transient_drive_failure(err),
    });
    return undefined;
  }
}

/** Drops tracking state for one item so it is reprocessed as new content. */
function forget_item_tracking(tracking: FileTrackingState, item_id: string): void {
  delete tracking.previous_path_by_file_id[item_id];
  delete tracking.previous_name_by_file_id[item_id];
  delete tracking.previous_etag_by_file_id[item_id];
}
