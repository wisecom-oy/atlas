import type {
  SharePointChangeType,
  SharePointDeltaItem,
  SharePointSiteConnector,
  TenantContext,
} from '@wisecom/atlas-types';
import {
  clear_item_failure,
  record_item_failure,
} from '@wisecom/atlas-core/services/shared/backup-item-tracking/failed-item-ledger';
import { is_listed_size_part_limit_refusal } from '@wisecom/atlas-core/services/shared/object-streaming/multipart-part-plan';
import { is_download_refused } from '@wisecom/atlas-m365-graph';
import { spares_failed_item_attempt } from '@wisecom/atlas-drive/backup/error-classification/transient-download-failure';
import {
  record_file_permission_digest,
  with_captured_permissions,
  type PermissionObservation,
} from '@wisecom/atlas-drive/backup/metadata-capture/sharing-capture';
import { carry_forward_unread_permissions } from '@wisecom/atlas-drive/backup/metadata-capture/unread-permissions';
import { accumulate_version_stats, build_stored_entry } from '@/services/backup/backup-builders';
import { process_backup_file } from '@/services/backup/backup-file-processor';
import type { LibraryProcessingState } from '@/services/backup/library-item-processor';
import { record_unread_permissions } from '@/services/backup/library-unread-permissions';
import type { SiteBackupRun } from '@/services/backup/site-backup-run';
import { capture_owed_file_versions } from '@/services/versioning/version-sync';

type StoredFile = NonNullable<Awaited<ReturnType<typeof process_backup_file>>>;

/** Why a file is stored: its change type, and the permissions observed for it this run. */
export interface FileChange {
  readonly change_type: SharePointChangeType;
  readonly observation: PermissionObservation;
}

/** Records a quarantined file on the ledger as a permanent failure, without downloading it. */
export function record_quarantined_file(
  library_state: LibraryProcessingState,
  item: SharePointDeltaItem,
): void {
  library_state.failed_item_ids.add(item.item_id);
  library_state.failed_items = record_item_failure(library_state.failed_items, {
    item_id: item.item_id,
    drive_id: item.drive_id,
    name: item.file_name,
    reason: `Quarantined by Microsoft 365 malware policy: ${item.file_name} (${item.item_id})`,
    permanent: true,
  });
}

/**
 * Downloads a changed file, captures the versions it owes, then records its entry and tracking. A
 * download that is refused or yields nothing is recorded on the ledger and stops there.
 */
export async function store_changed_file(
  run: SiteBackupRun,
  item: SharePointDeltaItem,
  library_state: LibraryProcessingState,
  change: FileChange,
): Promise<void> {
  const { connector, site_id, ctx } = run;
  const abort_signal = run.options.abort_signal;
  const result = await download_or_record_refusal(
    connector,
    item,
    site_id,
    ctx,
    library_state,
    abort_signal,
  );
  if (!result) return;

  if (result.deduplicated) library_state.library_files_deduplicated++;
  if (result.stored) library_state.library_files_stored++;

  await capture_file_versions(run, item, result.deduplicated, abort_signal);
  await record_stored_file(run, item, library_state, change, result);
}

/** Captures the versions a file owes and adds the outcome to the run's version totals. */
async function capture_file_versions(
  run: SiteBackupRun,
  item: SharePointDeltaItem,
  deduplicated: boolean,
  abort_signal: AbortSignal | undefined,
): Promise<void> {
  const { connector, site_id, ctx, versions, version_stats } = run;
  // Deduplicated content still owes versions when an earlier run stopped before capturing them.
  const version_result = await capture_owed_file_versions(
    { connector, ctx, owner_id: site_id, snapshot_id: run.snapshot_id, abort_signal },
    item,
    versions,
    deduplicated,
  );
  if (version_result) {
    accumulate_version_stats(version_result, version_stats, (s, u, f) => {
      version_stats.total_versions_stored = s;
      version_stats.total_versions_unavailable = u;
      version_stats.total_versions_failed = f;
    });
  }
}

/**
 * Adds a stored file's entry with its permissions, clears its ledger failure, records an unread
 * permission read, and updates the tracking the next run classifies against.
 */
async function record_stored_file(
  run: SiteBackupRun,
  item: SharePointDeltaItem,
  library_state: LibraryProcessingState,
  change: FileChange,
  result: StoredFile,
): Promise<void> {
  const { tracking, capture } = run;
  // A failed permission read keeps the newest earlier entry's grants; the guard records the failure.
  const stored_permissions = await carry_forward_unread_permissions(
    item.item_id,
    change.observation,
    capture.sharing,
  );
  library_state.library_entries.push(
    with_captured_permissions(
      // The stored length, which is the refreshed size when the file grew on its first download (#759).
      build_stored_entry(
        { ...item, size_bytes: result.size_bytes },
        result.storage_key,
        result.checksum,
        change.change_type,
        library_state.library_name,
      ),
      stored_permissions,
    ),
  );
  record_file_permission_digest(tracking, item.item_id, stored_permissions);
  library_state.failed_items = clear_item_failure(library_state.failed_items, item.item_id);
  record_unread_permissions(library_state, item, capture);
  tracking.previous_path_by_file_id[item.item_id] = item.parent_path;
  tracking.previous_name_by_file_id[item.item_id] = item.file_name;
  tracking.previous_kind_by_file_id[item.item_id] = 'file';
  if (item.etag) tracking.previous_etag_by_file_id[item.item_id] = item.etag;
}

/**
 * Downloads one item, recording a service refusal against it and returning
 * undefined when there is nothing to store.
 *
 * A refusal is permanent for this item but not for the run, so it is recorded the
 * way a quarantined item is. A missing grant is deliberately not caught: it applies
 * to every item and must stop the run (issue #246). A file too large for the
 * multipart part limit is recorded as permanent too (issue #925). Mirrors the OneDrive twin.
 */
async function download_or_record_refusal(
  connector: SharePointSiteConnector,
  item: SharePointDeltaItem,
  site_id: string,
  ctx: TenantContext,
  library_state: LibraryProcessingState,
  abort_signal?: AbortSignal,
): Promise<Awaited<ReturnType<typeof process_backup_file>>> {
  const record = (
    reason: string,
    outcome: { permanent?: boolean; consumes_attempt?: boolean } = {},
  ): undefined => {
    library_state.failed_item_ids.add(item.item_id);
    library_state.failed_items = record_item_failure(library_state.failed_items, {
      item_id: item.item_id,
      drive_id: item.drive_id,
      name: item.file_name,
      reason,
      ...(outcome.permanent === true ? { permanent: true } : {}),
      ...(outcome.consumes_attempt === false ? { consumes_attempt: false } : {}),
    });
    return undefined;
  };

  try {
    const result = await process_backup_file(connector, item, site_id, ctx, abort_signal);
    return result ?? record('file content could not be downloaded');
  } catch (err) {
    // An expired URL or a failure outside the file costs no attempt (issues #718, #857).
    if (spares_failed_item_attempt(err)) return record(err.message, { consumes_attempt: false });
    if (!is_download_refused(err) && !is_listed_size_part_limit_refusal(err)) throw err;
    return record(err.message, { permanent: true });
  }
}
