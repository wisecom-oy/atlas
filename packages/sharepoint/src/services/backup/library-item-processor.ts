import { is_item_unavailable } from '@wisecom/atlas-core/services/shared/graph-traffic/graph-item-attribution';
import { is_graph_outage } from '@wisecom/atlas-core/services/shared/graph-traffic/graph-outage-latch';
import type {
  DriveEntryKind,
  DriveFolderColor,
  DriveFolderRecord,
  SharePointChangeType,
  SharePointDeltaItem,
  SharePointManifestEntry,
} from '@wisecom/atlas-types';
import { logger } from '@wisecom/atlas-core/utils/logger';
import {
  clear_item_failure,
  record_item_failure,
} from '@wisecom/atlas-core/services/shared/backup-item-tracking/failed-item-ledger';
import type { FailedItemLedger } from '@wisecom/atlas-core/services/shared/backup-item-tracking/failed-item-ledger';
import { build_deleted_entry } from '@/services/backup/backup-builders';
import { resolve_backed_up_kind } from '@wisecom/atlas-drive';
import { is_storage_failure } from '@wisecom/atlas-drive/backup/error-classification/storage-failure';
import { classify_change_type } from '@/services/backup/change-classifier';
import { track_tombstones } from '@wisecom/atlas-drive/backup/delta-scan/tombstone-tracking';
import { process_folder_item } from '@wisecom/atlas-drive/backup/metadata-capture/folder-item-processor';
import {
  type DriveSharingCapture,
  record_file_permission_digest,
  type PermissionObservation,
} from '@wisecom/atlas-drive/backup/metadata-capture/sharing-capture';
import { relocate_unchanged_file } from '@wisecom/atlas-drive/backup/folder-moves/unchanged-file-relocation';
import { plan_sharing_only_change } from '@wisecom/atlas-drive/backup/metadata-capture/sharing-only-change';
import { forget_pending_versions } from '@/services/versioning/version-sync';
import type { SiteBackupRun } from '@/services/backup/site-backup-run';
import {
  record_quarantined_file,
  store_changed_file,
  type FileChange,
} from '@/services/backup/changed-file-processor';
import { record_unread_permissions } from '@/services/backup/library-unread-permissions';

export interface FileTrackingState {
  previous_path_by_file_id: Record<string, string>;
  previous_name_by_file_id: Record<string, string>;
  previous_etag_by_file_id: Record<string, string>;
  previous_kind_by_file_id: Record<string, DriveEntryKind>;
  /** Digest of each item's captured permissions; see `SharePointDeltaCursor`. */
  permission_digest_by_item_id?: Record<string, string>;
  /** Colour of each coloured folder's newest entry; see `SharePointDeltaCursor`. */
  folder_color_by_item_id?: Record<string, DriveFolderColor>;
  /** Every folder of each indexed library; see `SharePointDeltaCursor`. */
  folder_by_item_id?: Record<string, DriveFolderRecord>;
}

export interface LibraryProcessingState {
  library_entries: SharePointManifestEntry[];
  /** Name of the library being processed, recorded so a cross-site restore can place these entries. */
  library_name: string;
  library_files_stored: number;
  library_files_deduplicated: number;
  library_deleted_items: number;
  /** Site-wide failed-item ledger, updated in place as items succeed or fail. */
  failed_items: FailedItemLedger;
  /**
   * Items that failed in THIS run. The ledger also carries older failures,
   * which say nothing about whether this batch's notebooks came through whole.
   */
  failed_item_ids: Set<string>;
}

export interface VersionStatsState {
  total_versions_stored: number;
  total_versions_unavailable: number;
  total_versions_failed: number;
  /** Version failures reported by file rather than only counted (issue #1161). */
  version_failures?: string[];
}

/** What the run reports per processed item: its name, whether it is a file or a folder, and whether it was deleted. */
export type ProcessedItemRef = Pick<SharePointDeltaItem, 'file_name' | 'kind'> &
  Partial<Pick<SharePointDeltaItem, 'deleted'>>;

/**
 * Processes a single delta item and updates library and tracking state: a folder, a deleted file,
 * a sharing-only change, a quarantined file, or a changed file that is downloaded and stored.
 */
export async function process_delta_item(
  run: SiteBackupRun,
  item: SharePointDeltaItem,
  library_state: LibraryProcessingState,
): Promise<void> {
  const { tracking, capture } = run;
  const effective_kind = resolve_backed_up_kind(item, tracking.previous_kind_by_file_id);
  if (effective_kind !== 'file') {
    await record_folder_item(run, item, library_state);
    return;
  }

  const classified = classify_change_type(
    item,
    tracking.previous_path_by_file_id,
    tracking.previous_name_by_file_id,
    tracking.previous_etag_by_file_id,
  );

  if (item.deleted) {
    record_deleted_file(run, item, library_state, classified);
    return;
  }

  const observation = await capture.sharing.observe(item, tracking);
  const change_type =
    classified ??
    (await sharing_only_change(item, observation, tracking, library_state, capture.sharing));
  if (change_type === undefined) {
    record_unread_permissions(library_state, item, capture);
    return;
  }
  if (await record_relocated_file(run, item, library_state, { change_type, observation })) return;

  // Quarantined content is never served, so attempting the download only burns
  // the Graph retry budget: the refusal arrives as an aborted transfer, which
  // `is_network_error` classifies as retryable, and a single blocked file can
  // then hold a backup for the full ~23 minute budget (issue #53).
  if (item.quarantined === true) {
    record_quarantined_file(library_state, item);
    return;
  }

  await store_changed_file(run, item, library_state, { change_type, observation });
}

/** Records a file whose folder moved over its earlier content; false when it must be downloaded. */
async function record_relocated_file(
  run: SiteBackupRun,
  item: SharePointDeltaItem,
  library_state: LibraryProcessingState,
  change: FileChange,
): Promise<boolean> {
  const entry = await relocate_unchanged_file(item, change, run.tracking, run.capture.sharing);
  if (entry === undefined) return false;
  library_state.library_entries.push({ ...entry, library_name: library_state.library_name });
  library_state.failed_items = clear_item_failure(library_state.failed_items, item.item_id);
  record_unread_permissions(library_state, item, run.capture);
  return true;
}

/** Records a folder's entry, clears its ledger failure, and records an unread permission read. */
async function record_folder_item(
  run: SiteBackupRun,
  item: SharePointDeltaItem,
  library_state: LibraryProcessingState,
): Promise<void> {
  const entry = await process_folder_item(item, run.tracking, run.capture);
  if (entry)
    library_state.library_entries.push({ ...entry, library_name: library_state.library_name });
  // A folder fails only by throwing, so one that got here is no longer a failure of its own.
  library_state.failed_items = clear_item_failure(library_state.failed_items, item.item_id);
  record_unread_permissions(library_state, item, run.capture);
}

/**
 * Drops a deleted file's pending versions, clears its ledger failure and, unless its deletion is
 * already recorded, records its tombstone entry.
 */
function record_deleted_file(
  run: SiteBackupRun,
  item: SharePointDeltaItem,
  library_state: LibraryProcessingState,
  classified: SharePointChangeType | undefined,
): void {
  const { tracking } = run;
  forget_pending_versions(run.versions, item.item_id);
  library_state.failed_items = clear_item_failure(library_state.failed_items, item.item_id);
  if (!classified) return;
  // Graph omits `name` for a removed item, so the last name we saw is the
  // only one there is (issue #139).
  const file_name = item.file_name || (tracking.previous_name_by_file_id[item.item_id] ?? '');
  const entry = build_deleted_entry({ ...item, file_name }, classified, library_state.library_name);
  library_state.library_deleted_items++;
  library_state.library_entries.push(entry);
  track_tombstones(tracking, [entry]);
}

/** Processes one item, recording a ledger failure instead of failing the library. */
export async function process_item_guarded(
  run: SiteBackupRun,
  item: SharePointDeltaItem,
  library_state: LibraryProcessingState,
): Promise<void> {
  const abort_signal = run.options.abort_signal;
  try {
    await process_delta_item(run, item, library_state);
  } catch (err) {
    // A cancelled transfer is the run stopping, not the item failing. Recording it would spend one
    // of the item's five ledger attempts and eventually skip the file for good (issue #344). A Graph
    // outage is not the item's failure either: it fails the library, which keeps its delta link (#881).
    // Nor is a storage failure, such as a full disk or an S3 5xx, as on OneDrive (issue #917).
    if (abort_signal?.aborted === true || is_graph_outage(err) || is_storage_failure(err)) {
      throw err;
    }
    const reason = err instanceof Error ? err.message : String(err);
    logger.warn(`SharePoint item ${item.item_id} (${item.file_name}) failed: ${reason}`);
    library_state.failed_item_ids.add(item.item_id);
    library_state.failed_items = record_item_failure(library_state.failed_items, {
      item_id: item.item_id,
      drive_id: item.drive_id,
      name: item.file_name,
      reason,
      // A 5xx is no verdict on the file, even one Graph gave for this file alone (issue #1161).
      consumes_attempt: !is_item_unavailable(err),
    });
  }
}

/**
 * What to do with a file whose content and location did not change: nothing (undefined), an entry
 * carrying its new permissions over the earlier blob (pushed here, then undefined), or `updated`
 * when no earlier blob is known and the file has to be downloaded.
 */
async function sharing_only_change(
  item: SharePointDeltaItem,
  observation: PermissionObservation,
  tracking: FileTrackingState,
  library_state: LibraryProcessingState,
  sharing: DriveSharingCapture,
): Promise<SharePointChangeType | undefined> {
  const plan = await plan_sharing_only_change(item, observation, sharing);
  if (plan.kind === 'download') return 'updated';
  if (plan.kind === 'entry') {
    library_state.library_entries.push({ ...plan.entry, library_name: library_state.library_name });
    record_file_permission_digest(tracking, item.item_id, observation);
  }
  // Read permissions settle a file listed for a failed read, changed or not (issue #856).
  if (observation.read) {
    library_state.failed_items = clear_item_failure(library_state.failed_items, item.item_id);
  }
  return undefined;
}
