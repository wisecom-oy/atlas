import { run_with_owner_lease_when_writable } from '@wisecom/atlas-core/services/lease/run-with-owner-lease';
import { throw_if_storage_read_failed } from '@wisecom/atlas-core/services/shared/stored-objects/storage-read-failure';
import { normalize_owner_id } from '@wisecom/atlas-core/services/shared/identifier-normalization';
import {
  begin_operation_progress,
  emit_operation_progress,
  finish_operation_progress,
} from '@wisecom/atlas-core/services/shared/run-lifecycle/operation-progress';
import { run_cancellable } from '@wisecom/atlas-core/services/shared/run-lifecycle/cancellable-run';
import { UploadCommitUnknownError } from '@wisecom/atlas-types';
import { is_active_run_cancelled } from '@wisecom/atlas-core/services/shared/graph-traffic/graph-request-context';
import { logger } from '@wisecom/atlas-core/utils/logger';
import type {
  DriveRestoredVersion,
  DriveUploadOptions,
  DriveRef,
  DriveUploadTarget,
  DriveVersionPlacement,
  DriveVersionRestoreOptions,
  DriveVersionRestoreResult,
  LargeFileContent,
  OwnerLeasePort,
  ReadableVersionIndexListing,
  TenantContext,
  TenantContextFactory,
} from '@wisecom/atlas-types';
import { UnreadableObjectsError } from '@wisecom/atlas-types';
import type {
  DriveFileVersionIndexView,
  DriveFileVersionRecord,
  DriveWorkload,
} from '@/drive-ports';
import { select_versions_to_restore } from '@/versioning/version-selection';
import { build_restored_file_name, split_parent_path } from '@/versioning/version-placement';
import { keep_one_version_per_path } from '@/restore/one-write-per-path';
import type { RestoreContentRead } from '@/restore/restore-content-read';
import {
  conflict_behavior_of,
  describe_version_failure,
  route_to_recorded_drives,
  type RoutedVersion,
  type VersionRouter,
} from '@/restore/version-routing';
import { stop_failed_restore } from '@/restore/storage-read-failure';
import { format_bytes } from '@/shared/format-bytes';

/** The upload surface of a drive connector; both provider connectors satisfy it structurally. */
export interface DriveUploadConnector {
  upload_small_file(
    target: DriveUploadTarget,
    content: Buffer,
    options?: DriveUploadOptions,
  ): Promise<string | undefined>;
  upload_large_file(
    target: DriveUploadTarget,
    content: LargeFileContent,
    options?: DriveUploadOptions,
  ): Promise<string | undefined>;
}

/** What a provider supplies to the shared version restore flow. */
export interface DriveVersionRestoreDeps {
  readonly workload: DriveWorkload;
  readonly tenant_factory: TenantContextFactory;
  /** Takes the owner's lease for the restore. */
  readonly leases: OwnerLeasePort;
  readonly connector: DriveUploadConnector;
  readonly list_indexes: (
    ctx: TenantContext,
    owner_id: string,
  ) => Promise<ReadableVersionIndexListing<DriveFileVersionIndexView>>;
  /** Reads a stored version blob, verifying it, or says why it cannot be restored. */
  readonly download_blob: (
    ctx: TenantContext,
    version: DriveFileVersionRecord,
  ) => Promise<RestoreContentRead>;
  /** Resolves or creates the folder chain the restored file goes into, within one drive. */
  readonly ensure_folder_path: (
    drive: DriveRef,
    parent_path: string,
    folder_ids: Map<string, string>,
  ) => Promise<string | undefined>;
  /** Picks each version's drive. Left out, every version goes to the drive its row records. */
  readonly route_versions?: VersionRouter | undefined;
}

/**
 * Pushes stored version bytes back into a live drive.
 *
 * Uploads the bytes Atlas holds rather than calling Graph's `restoreVersion`. `restoreVersion`
 * promotes a version the *service* still has, so it cannot help once version history is trimmed
 * or the file is gone, and its result cannot be checked against the manifest checksum. Uploading
 * a verified copy is the only path that guarantees the operator gets what the backup recorded.
 */
export async function restore_drive_version(
  deps: DriveVersionRestoreDeps,
  tenant_id: string,
  owner_id: string,
  options: DriveVersionRestoreOptions,
): Promise<DriveVersionRestoreResult> {
  // Under the run's abort signal, so Ctrl+C also ends a Graph retry or throttle wait (#682).
  // A run cancelled before it could build its own result restored nothing.
  return run_cancellable(
    options,
    () => restore_selected_versions(deps, tenant_id, normalize_owner_id(owner_id), options),
    () => {
      finish_operation_progress(options, 'restore', deps.workload, 0, 0, true);
      return nothing_restored(options);
    },
  );
}

/** The result of a run that stopped before restoring anything. */
function nothing_restored(options: DriveVersionRestoreOptions): DriveVersionRestoreResult {
  return {
    files_restored: 0,
    files_skipped: 0,
    restored: [],
    errors: [],
    interrupted: true,
    placement: options.placement ?? 'copy',
  };
}

/** Selects the versions the options ask for and uploads each, stopping at an interrupt. */
async function restore_selected_versions(
  deps: DriveVersionRestoreDeps,
  tenant_id: string,
  owner_id: string,
  options: DriveVersionRestoreOptions,
): Promise<DriveVersionRestoreResult> {
  const { workload } = deps;
  const placement: DriveVersionPlacement = options.placement ?? 'copy';

  if (begin_operation_progress(options, 'restore', workload)) {
    finish_operation_progress(options, 'restore', workload, 0, 0);
    return nothing_restored(options);
  }

  const tenant_ctx = await deps.tenant_factory.create_readonly(tenant_id);
  try {
    const scope = { workload, owner_id, operation: 'restore' } as const;
    return await run_with_owner_lease_when_writable(deps.leases, tenant_ctx, scope, (ctx) =>
      restore_versions_leased(deps, ctx, tenant_id, owner_id, options, placement),
    );
  } finally {
    tenant_ctx.destroy();
  }
}

/**
 * The values one version restore carries to every version it uploads. `folder_ids` is the run's
 * own memo of resolved folders, shared by reference across versions.
 */
interface VersionRestoreRun {
  readonly deps: DriveVersionRestoreDeps;
  readonly ctx: TenantContext;
  readonly tenant_id: string;
  readonly owner_id: string;
  readonly folder_ids: Map<string, string>;
  readonly placement: DriveVersionPlacement;
}

/** Restores the selected versions while holding the owner's lease. */
async function restore_versions_leased(
  deps: DriveVersionRestoreDeps,
  ctx: TenantContext,
  tenant_id: string,
  owner_id: string,
  options: DriveVersionRestoreOptions,
  placement: DriveVersionPlacement,
): Promise<DriveVersionRestoreResult> {
  const { workload } = deps;
  const indexes = readable_indexes_or_raise(await deps.list_indexes(ctx, owner_id));
  const selection = select_versions_to_restore(indexes, options);
  // The version row records the drive it came from, so an owning segment with several drives needs
  // no guess like "the first drive". A provider's router only moves versions off a drive that is
  // gone.
  const destinations = deps.route_versions
    ? await deps.route_versions(ctx, { tenant_id, owner_id }, selection.selected, options)
    : route_to_recorded_drives(selection.selected);
  const routing = keep_one_version_per_path(destinations, indexes, options);

  // One memo for all drives: `ensure_folder_path` keys it by `drive_id:path`, so two drives
  // holding the same path cannot collide in it (issue #316).
  const folder_ids = new Map<string, string>();
  const run: VersionRestoreRun = { deps, ctx, tenant_id, owner_id, folder_ids, placement };
  const restored: DriveRestoredVersion[] = [];
  const errors: string[] = [...selection.skipped, ...routing.errors];
  let files_skipped = selection.skipped.length + routing.files_skipped;
  const total_files = selection.skipped.length + selection.selected.length;

  emit_operation_progress(options, {
    operation: 'restore',
    workload,
    phase: 'processing',
    processed: 0,
    total: routing.routed.length,
  });

  for (const [index, candidate] of routing.routed.entries()) {
    if (options.should_interrupt?.() === true || options.abort_signal?.aborted === true) break;
    const outcome = await restore_one_version(run, candidate).catch((err: unknown) =>
      stop_failed_restore(workload, restored.length, err),
    );
    // Cut short by Ctrl+C: neither restored nor skipped, so the count reads as interrupted. A
    // version whose final chunk may have landed is still named (issue #892).
    if (outcome.cancelled === true) {
      if (outcome.error) errors.push(outcome.error);
      break;
    }
    if (outcome.restored) restored.push(outcome.restored);
    else {
      files_skipped++;
      if (outcome.error) errors.push(outcome.error);
    }
    emit_operation_progress(options, {
      operation: 'restore',
      workload,
      phase: 'processing',
      processed: index + 1,
      total: routing.routed.length,
      current: candidate.version.file_name,
    });
  }

  const interrupted = finish_operation_progress(
    options,
    'restore',
    workload,
    restored.length + files_skipped,
    total_files,
    // Against the same total reported above: `files_skipped` starts at the pre-skipped count,
    // so comparing it with `routed.length` alone under-reports an early stop.
    restored.length + files_skipped < total_files,
  );

  return {
    files_restored: restored.length,
    files_skipped,
    restored,
    errors,
    interrupted,
    placement,
  };
}

/**
 * Returns the index rows when every index object was read, and refuses otherwise.
 *
 * Selection reads the whole history: a cutoff takes the newest version before it, and a path or
 * name resolves only when no other file's rows match it. The newer version, or the rows that make
 * a path ambiguous, can sit in the object that could not be read, so going on would roll a file
 * back to older bytes, or to another file's, without saying so (issue #631).
 */
function readable_indexes_or_raise(
  listing: ReadableVersionIndexListing<DriveFileVersionIndexView>,
): readonly DriveFileVersionIndexView[] {
  if (listing.unreadable_keys.length === 0) return listing.indexes;
  throw new UnreadableObjectsError(
    'Versions cannot be selected while version index objects are unreadable',
    listing.unreadable_keys,
  );
}

/**
 * Fetches one stored version and uploads it, honouring the placement choice. Throws a failure of
 * storage, which every later version would meet too.
 */
async function restore_one_version(
  run: VersionRestoreRun,
  candidate: RoutedVersion,
): Promise<{ restored?: DriveRestoredVersion; error?: string; cancelled?: true }> {
  const { deps, ctx, tenant_id, owner_id, folder_ids, placement } = run;
  const { version, original_path, drive_id } = candidate;
  const drive: DriveRef = { tenant_id, owner_id, drive_id };
  try {
    const read = await deps.download_blob(ctx, version);
    if (read.kind === 'unrestorable') return { error: `${original_path}: ${read.reason}` };
    const content = read.content;

    const { parent_path } = split_parent_path(original_path);
    const parent_id = await deps.ensure_folder_path(drive, parent_path, folder_ids);
    if (!parent_id) {
      return { error: `${original_path}: could not resolve or create ${parent_path}` };
    }

    const file_name = build_restored_file_name(version, placement);
    // Issue #242: without this the service stamps the restore time, and the rolled-back file
    // looks like it was authored during the incident.
    const file_system_info = version.last_modified_at
      ? { last_modified_at: version.last_modified_at }
      : undefined;
    // The blob reader decides buffered or streamed by the recorded size, so the shape it returns
    // is also the upload to use: a stream is only produced for a file past the small-file limit.
    const target: DriveUploadTarget = { ...drive, parent_id, file_name };
    const upload_options: DriveUploadOptions = {
      conflict_behavior: conflict_behavior_of(candidate, placement),
      file_system_info,
    };
    if (Buffer.isBuffer(content)) {
      await deps.connector.upload_small_file(target, content, upload_options);
    } else {
      await deps.connector.upload_large_file(target, content, upload_options);
    }

    const restored_to = parent_path === '/' ? `/${file_name}` : `${parent_path}/${file_name}`;
    logger.info(`Restored a file version (${format_bytes(version.size_bytes)})`);
    logger.debug(
      `Restored version ${version.version_id ?? '(current-state row)'} of ${candidate.file_id}`,
    );
    return {
      restored: {
        file_id: candidate.file_id,
        version_id: version.version_id,
        last_modified_at: version.last_modified_at,
        size_bytes: version.size_bytes,
        restored_to,
      },
    };
  } catch (err) {
    // An upload cut short by Ctrl+C is the run stopping, not a failed version (issue #682), unless
    // its final chunk was sent and may have created the file, which is named either way (#892).
    const may_exist = err instanceof UploadCommitUnknownError;
    if (is_active_run_cancelled() && !may_exist) return { cancelled: true };
    throw_if_storage_read_failed(err);
    const msg = describe_version_failure(candidate, err);
    logger.warn(`Skipped ${msg}`);
    return is_active_run_cancelled() ? { error: msg, cancelled: true } : { error: msg };
  }
}
