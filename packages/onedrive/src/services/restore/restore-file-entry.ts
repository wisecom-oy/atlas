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
  OneDriveConnector,
  OutcomeUnknownFile,
  OneDriveManifestEntry,
  OneDriveRestoreOptions,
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
import { ensure_onedrive_folder_path } from '@/services/restore/restore-folder-path';

/** Where one file is restored. */
export interface FileRestoreTarget {
  /** The target owner's drive the entry was routed to. */
  readonly drive: DriveRef;
  readonly folder_ids: Map<string, string>;
  readonly conflict: NonNullable<OneDriveRestoreOptions['conflict_behavior']>;
  readonly root: string;
  readonly file_name: string;
  /** Tells a refused file from a missing write grant (issue #1161). */
  readonly refusals: RestoreWriteRefusals;
}

/** How one file restore ended. A cancelled restore carries an error when the file may exist. */
export interface FileRestoreOutcome {
  readonly restored: boolean;
  readonly error?: string;
  /** Set when the upload may have committed although it failed (issue #893). */
  readonly outcome_unknown?: OutcomeUnknownFile;
  readonly cancelled?: true;
}

/**
 * Restores one file entry to the target drive, then reapplies its permissions when the operator
 * asked for them. A permission that cannot be reapplied is reported on the run's sharing summary
 * and never fails the file. Throws a refusal of every restore write, such as a missing grant.
 */
export async function restore_onedrive_file_entry(
  connector: OneDriveConnector,
  ctx: TenantContext,
  entry: OneDriveManifestEntry,
  target: FileRestoreTarget,
  sharing: ItemSharingRestoreDeps,
): Promise<FileRestoreOutcome> {
  const target_path = restore_parent_path(target.root, entry.parent_path);
  let parent_id: string | undefined;
  try {
    parent_id = await ensure_onedrive_folder_path(
      folder_creator_noting_accepted(connector, target.refusals),
      target.drive,
      target_path,
      target.folder_ids,
    );

    if (parent_id === undefined) {
      return { restored: false, error: `Could not create folder path: ${target_path}` };
    }

    // A damaged object fails only its own file, and the run goes on (issue #712). Recording the
    // reason is what makes the run exit partial instead of counting it as a quiet skip (#358).
    const read = await read_restore_content(ctx, entry);
    if (read.kind === 'unrestorable') {
      return { restored: false, error: `${entry.file_name}: ${read.reason}; skipped` };
    }
    const item_id = await upload_content(connector, entry, target, parent_id, read.content);
    target.refusals.record_accepted_write();
    logger.info(`Restored a file (${format_bytes(entry.size_bytes)})`);
    logger.debug(`Restored file ${entry.file_id}`);
    await apply_restored_file_permissions(sharing, target.drive.drive_id, item_id, entry);
    return { restored: true };
  } catch (err) {
    // An upload cut short by Ctrl+C is the run stopping, not a failed file (issue #682), unless the
    // request that creates the file was sent and may have landed, which is named either way
    // (issues #892, #893).
    const may_exist = err instanceof WriteOutcomeUnknownError;
    if (is_active_run_cancelled() && !may_exist) return { restored: false, cancelled: true };
    throw_if_storage_read_failed(err);
    // A refusal of every write would fail each remaining file the same way (issue #871).
    const write = parent_id === undefined ? 'folder' : 'file';
    const failure = restore_write_failure('onedrive', target.refusals, write, err);
    const msg = `${entry.file_name}: ${failure instanceof Error ? failure.message : String(failure)}`;
    logger.warn(`Skipped ${entry.file_name}: ${msg}`);
    const unknown = unknown_file_upload(err, target_path, target.file_name, msg);
    return {
      restored: false,
      error: msg,
      ...(unknown !== undefined && { outcome_unknown: unknown }),
      ...(is_active_run_cancelled() && { cancelled: true as const }),
    };
  }
}

/**
 * Uploads the content in the shape the blob reader returned: a buffer below the small-file limit,
 * a stream above it. Resolves the created item's id when Graph returned one.
 */
async function upload_content(
  connector: OneDriveConnector,
  entry: OneDriveManifestEntry,
  target: FileRestoreTarget,
  parent_id: string,
  content: LargeFileContent,
): Promise<string | undefined> {
  const upload_target: DriveUploadTarget = {
    ...target.drive,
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
