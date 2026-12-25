import { WriteOutcomeUnknownError } from '@wisecom/atlas-types';
import { is_active_run_cancelled } from '@wisecom/atlas-core/services/shared/graph-traffic/graph-request-context';
import type { RestoreWriteRefusals } from '@wisecom/atlas-core/services/shared/restore-target/restore-write-refusals';
import { folder_creator_noting_accepted } from '@wisecom/atlas-drive/restore/folder-path';
import { restore_parent_path } from '@wisecom/atlas-drive/restore/restore-destination';
import { format_bytes } from '@wisecom/atlas-drive/shared/format-bytes';
import { logger } from '@wisecom/atlas-core/utils/logger';
import type {
  DriveRef,
  DriveUploadOptions,
  DriveUploadTarget,
  LargeFileContent,
  OutcomeUnknownFile,
  SharePointManifestEntry,
  SharePointSiteConnector,
  TenantContext,
} from '@wisecom/atlas-types';
import { read_restore_content } from '@wisecom/atlas-drive/restore/restore-content-read';
import {
  apply_restored_file_permissions,
  type ItemSharingRestoreDeps,
} from '@wisecom/atlas-drive/restore/item-sharing-restore';
import { restore_write_failure } from '@wisecom/atlas-drive/restore/restore-run-refusal';
import { unknown_file_upload } from '@wisecom/atlas-drive/restore/outcome-unknown-file';
import { throw_if_storage_read_failed } from '@wisecom/atlas-core/services/shared/stored-objects/storage-read-failure';
import { ensure_sharepoint_folder_path } from '@/services/restore/restore-folder-path';

/** Where one file is restored. */
export interface FileRestoreTarget {
  /** The target site's library the entry was routed to; `owner_id` is the target site. */
  readonly library: DriveRef;
  readonly conflict: string;
  readonly folder_ids: Map<string, string>;
  readonly root: string;
  readonly file_name: string;
  /** Tells a refused file from a missing write grant (issue #1161). */
  readonly refusals: RestoreWriteRefusals;
}

/** Where the failures of a SharePoint restore are recorded. */
export interface FileRestoreReport {
  readonly errors: string[];
  /** The files among `errors` whose upload may have committed (issue #893). */
  readonly outcome_unknown: OutcomeUnknownFile[];
}

/**
 * Restores one file entry, reporting whether it landed or was skipped, then reapplies its
 * permissions when the operator asked for them. A permission that cannot be reapplied is reported
 * on the run's sharing summary and never fails the file. Throws a refusal of every restore write,
 * such as a missing grant.
 */
export async function restore_sharepoint_file_entry(
  connector: SharePointSiteConnector,
  ctx: TenantContext,
  entry: SharePointManifestEntry,
  target: FileRestoreTarget,
  report: FileRestoreReport,
  sharing: ItemSharingRestoreDeps,
): Promise<'restored' | 'skipped' | 'cancelled'> {
  const { errors } = report;
  const target_path = restore_parent_path(target.root, entry.parent_path);
  let parent_id: string | undefined;
  try {
    parent_id = await ensure_sharepoint_folder_path(
      folder_creator_noting_accepted(connector, target.refusals),
      target.library,
      target_path,
      target.folder_ids,
    );

    if (parent_id === undefined) {
      errors.push(
        `Could not create folder path: ${target_path} in drive ${target.library.drive_id}`,
      );
      return 'skipped';
    }

    // A damaged object fails only its own file, and the run goes on (issue #712). Recording the
    // reason is what makes the run exit partial instead of reporting success.
    const read = await read_restore_content(ctx, entry);
    if (read.kind === 'unrestorable') {
      errors.push(`${entry.file_name}: ${read.reason}; skipped`);
      return 'skipped';
    }
    const item_id = await upload_content(connector, entry, target, parent_id, read.content);
    target.refusals.record_accepted_write();
    logger.info(`Restored a file (${format_bytes(entry.size_bytes)})`);
    logger.debug(`Restored file ${entry.file_id}`);
    await apply_restored_file_permissions(sharing, target.library.drive_id, item_id, entry);
    return 'restored';
  } catch (err) {
    // An upload cut short by Ctrl+C is the run stopping, not a failed file (issue #682), unless the
    // request that creates the file was sent and may have landed, which is named either way
    // (issues #892, #893).
    const may_exist = err instanceof WriteOutcomeUnknownError;
    if (is_active_run_cancelled() && !may_exist) return 'cancelled';
    throw_if_storage_read_failed(err);
    // A refusal of every write would fail each remaining file the same way (issue #871).
    const write = parent_id === undefined ? 'folder' : 'file';
    const failure = restore_write_failure('sharepoint', target.refusals, write, err);
    const msg = `${entry.file_name}: ${failure instanceof Error ? failure.message : String(failure)}`;
    errors.push(msg);
    const unknown = unknown_file_upload(err, target_path, target.file_name, msg);
    if (unknown !== undefined) report.outcome_unknown.push(unknown);
    logger.warn(`Skipped ${entry.file_name}: ${msg}`);
    return is_active_run_cancelled() ? 'cancelled' : 'skipped';
  }
}

/**
 * Uploads the content in the shape the blob reader returned: a buffer below the small-file limit,
 * a stream above it. Resolves the created item's id when Graph returned one.
 */
async function upload_content(
  connector: SharePointSiteConnector,
  entry: SharePointManifestEntry,
  target: FileRestoreTarget,
  parent_id: string,
  content: LargeFileContent,
): Promise<string | undefined> {
  const upload_target: DriveUploadTarget = {
    ...target.library,
    parent_id,
    file_name: target.file_name,
  };
  const options: DriveUploadOptions = {
    conflict_behavior: target.conflict,
    file_system_info: entry.file_system_info,
  };
  if (Buffer.isBuffer(content)) {
    return connector.upload_small_file(upload_target, content, options);
  }
  return connector.upload_large_file(upload_target, content, options);
}
