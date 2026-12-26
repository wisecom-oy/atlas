import { emit_operation_progress } from '@wisecom/atlas-core/services/shared/run-lifecycle/operation-progress';
import { RestoreWriteRefusals } from '@wisecom/atlas-core/services/shared/restore-target/restore-write-refusals';
import {
  assert_renameable,
  resolve_restore_root,
} from '@wisecom/atlas-drive/restore/restore-destination';
import type { ItemSharingRestoreDeps } from '@wisecom/atlas-drive/restore/item-sharing-restore';
import type { DriveRestoreSelection } from '@wisecom/atlas-drive/restore/restore-selection';
import { SharingRestoreTally } from '@wisecom/atlas-drive/restore/sharing-restore-tally';
import type {
  OneDriveConnector,
  OneDriveDrive,
  OneDriveManifestEntry,
  OneDriveRestoreOptions,
  OutcomeUnknownFile,
  TenantContext,
} from '@wisecom/atlas-types';
import { NotFoundError } from '@wisecom/atlas-types';
import { build_drive_router, type RoutedDrive } from '@/services/restore/drive-router';

/** Which owner's snapshot a restore reads, under which context, and the caller's options. */
export interface RestoreRunSource {
  readonly connector: OneDriveConnector;
  readonly ctx: TenantContext;
  readonly tenant_id: string;
  readonly owner_id: string;
  readonly options: OneDriveRestoreOptions;
}

/** The owner a restore writes to and the drives Graph lists for them. */
export interface OneDriveRestoreTarget {
  readonly target_owner: string;
  readonly drives: OneDriveDrive[];
}

/**
 * The values one restore carries through its file and folder passes. The folder cache, sharing
 * tally, and error and outcome-unknown lists are the run's own objects, shared by reference.
 */
export interface OneDriveRestoreRun {
  readonly connector: OneDriveConnector;
  readonly ctx: TenantContext;
  readonly tenant_id: string;
  readonly target_owner: string;
  readonly options: OneDriveRestoreOptions;
  readonly selection: DriveRestoreSelection;
  readonly conflict: NonNullable<OneDriveRestoreOptions['conflict_behavior']>;
  readonly restore_root: string;
  readonly folder_ids: Map<string, string>;
  readonly refusals: RestoreWriteRefusals;
  readonly sharing: ItemSharingRestoreDeps;
  readonly resolve_target_drive: (entry: OneDriveManifestEntry) => RoutedDrive;
  readonly errors: string[];
  readonly outcome_unknown: OutcomeUnknownFile[];
}

/** How many selected files the file pass restored and how many it skipped. */
export interface RestoreFileCounts {
  readonly files_restored: number;
  readonly files_skipped: number;
}

/**
 * Names the owner the restore writes to and lists their drives.
 *
 * @throws NotFoundError when the target owner has no drive.
 */
export async function resolve_restore_target(
  connector: OneDriveConnector,
  tenant_id: string,
  owner_id: string,
  options: OneDriveRestoreOptions,
): Promise<OneDriveRestoreTarget> {
  const target_owner = options.target_owner_id ?? owner_id;
  const drives = await connector.list_drives({ tenant_id, owner_id: target_owner });
  if (!drives[0]) {
    throw new NotFoundError('No OneDrive drives found for target user');
  }
  return { target_owner, drives };
}

/**
 * Validates a rename, picks the restore root, creates the run's shared state, reports the run as
 * processing, then builds the router that places each entry in one of the target's drives.
 *
 * @throws Error when a rename resolves to more than one file, or when a cross-owner restore spans
 *   more than one source drive.
 */
export function start_restore_run(
  source: RestoreRunSource,
  selection: DriveRestoreSelection,
  target: OneDriveRestoreTarget,
): OneDriveRestoreRun {
  const { options } = source;
  const conflict = options.conflict_behavior ?? 'rename';
  assert_renameable(options.rename_to, selection.files.length);
  const restore_root = resolve_restore_root(options);
  const folder_ids = new Map<string, string>();
  const sharing: ItemSharingRestoreDeps = {
    connector: source.connector,
    restore_permissions: options.restore_permissions === true,
    tally: new SharingRestoreTally(),
  };
  const errors: string[] = [];
  const outcome_unknown: OutcomeUnknownFile[] = [];

  emit_operation_progress(options, {
    operation: 'restore',
    workload: 'onedrive',
    phase: 'processing',
    processed: 0,
    total: selection.files.length,
  });

  // Each entry records the drive it came from, and an owner can have several. Resolving one
  // target drive per run and writing everything into it put the second drive's files into
  // the first drive, silently, since every upload succeeded against real folder ids. With
  // `--conflict replace` that overwrote same-path files (issue #361).
  const resolve_target_drive = build_drive_router(
    selection.entries,
    target.drives.map((drive) => drive.drive_id),
    source.owner_id,
    target.target_owner,
  );
  return {
    connector: source.connector,
    ctx: source.ctx,
    tenant_id: source.tenant_id,
    target_owner: target.target_owner,
    options,
    selection,
    conflict,
    restore_root,
    folder_ids,
    refusals: new RestoreWriteRefusals(),
    sharing,
    resolve_target_drive,
    errors,
    outcome_unknown,
  };
}
