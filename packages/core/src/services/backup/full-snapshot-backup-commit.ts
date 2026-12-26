import type {
  HeldOwnerLease,
  ManifestObjectLockPolicy,
  NoSnapshotReason,
  TenantContext,
} from '@wisecom/atlas-types';
import type {
  FullSnapshotBackupOptions,
  FullSnapshotBackupResult,
  FullSnapshotBackupTarget,
  FullSnapshotManifestShape,
} from '@/services/backup/full-snapshot-backup-target';
import type {
  BackupContainer,
  ContainerLoopOutcome,
} from '@/services/backup/full-snapshot-container-loop';
import {
  compare_full_snapshot_entries,
  full_snapshot_containers_differ,
  type EntryChangeCounts,
} from '@/services/backup/full-snapshot-entry-changes';
import { extend_full_snapshot_retention } from '@/services/backup/full-snapshot-retention';
import type { RetentionExtension } from '@/services/shared/object-lock/run-object-lock';
import { finish_operation_progress } from '@/services/shared/run-lifecycle/operation-progress';

/** Everything a finished loop hands to the commit. */
export interface FullSnapshotCommitInput<M, E, G> {
  readonly lease: HeldOwnerLease;
  readonly tenant_id: string;
  readonly mailbox_id: string;
  /** The containers the run read. */
  readonly containers: readonly G[];
  /** Listed containers the workload does not back up. */
  readonly skipped: readonly G[];
  /**
   * Containers the listing left out whose direct read failed. The snapshot keeps their records
   * from `previous`, as it keeps their entries, so a restore can still place those entries.
   */
  readonly kept_container_ids: readonly string[];
  readonly previous: M | undefined;
  /** Manifests newer than `previous` that could not be read; they force a full read and a snapshot. */
  readonly unreadable_keys: readonly string[];
  readonly loop: ContainerLoopOutcome<E>;
  readonly options: FullSnapshotBackupOptions;
  /** The retention the run applied, recorded on the manifest it writes. */
  readonly object_lock: ManifestObjectLockPolicy | undefined;
  /** Present when the run also extends the retention of what its snapshot reuses. */
  readonly extension: RetentionExtension | undefined;
}

/** What the commit decided: the snapshot to write, if any, and whether the cursor may move. */
interface CommitPlan<M> {
  readonly snapshot: M | undefined;
  readonly writable: boolean;
  readonly counts: EntryChangeCounts;
}

/**
 * Decides what a run commits. A snapshot is written when the run may write, something changed
 * and there is content to record. An interrupted run writes nothing, and nor does a run built on
 * an older manifest when any container failed. A forced full run that read every container counts
 * as a change, so it always leaves a snapshot of its own, as the other workloads do (issue #1154).
 */
function plan_commit<M extends FullSnapshotManifestShape<E>, E, G extends BackupContainer, R, K, S>(
  target: FullSnapshotBackupTarget<M, E, G, R, K, S>,
  run: FullSnapshotCommitInput<M, E, G>,
  created_at: Date,
): CommitPlan<M> {
  const { previous, unreadable_keys, loop } = run;
  const previous_records =
    previous === undefined ? undefined : target.containers.container_records_of(previous);
  const records = [
    ...run.containers.map((container) => target.containers.record_of(container)),
    ...kept_records_of(target.containers.record_id_of, previous_records, run.kept_container_ids),
  ];
  const counts = compare_full_snapshot_entries(
    target.entry_changes,
    previous?.entries ?? [],
    loop.entries,
  );
  const changed =
    counts.changed + counts.removed + counts.refreshed > 0 ||
    full_snapshot_containers_differ(previous_records, records) ||
    unreadable_keys.length > 0 ||
    (run.options.force_full === true && loop.errors.length === 0);
  const has_content =
    loop.entries.length > 0 || previous !== undefined || unreadable_keys.length > 0;
  const writable = !loop.interrupted && (unreadable_keys.length === 0 || loop.errors.length === 0);
  const snapshot =
    writable && changed && has_content
      ? target.build_manifest({
          tenant_id: run.tenant_id,
          mailbox_id: run.mailbox_id,
          snapshot_id: target.new_snapshot_id(created_at.getTime()),
          created_at,
          containers: records,
          entries: loop.entries,
          object_lock: run.object_lock,
        })
      : undefined;
  return { snapshot, writable, counts };
}

/** The previous snapshot's records of the containers the run kept without reading them. */
function kept_records_of<R>(
  record_id_of: (record: R) => string,
  previous_records: readonly R[] | undefined,
  kept_container_ids: readonly string[],
): R[] {
  if (previous_records === undefined || kept_container_ids.length === 0) return [];
  const kept = new Set(kept_container_ids);
  return previous_records.filter((record) => kept.has(record_id_of(record)));
}

/** Why a clean run wrote no snapshot; undefined when it wrote one, failed, or was interrupted. */
function no_snapshot_reason<M, E, G>(
  run: FullSnapshotCommitInput<M, E, G>,
  snapshot: M | undefined,
): NoSnapshotReason | undefined {
  const { loop } = run;
  if (snapshot !== undefined || loop.errors.length > 0 || loop.interrupted) return undefined;
  return run.previous === undefined && loop.entries.length === 0 ? 'no_content' : 'no_changes';
}

/**
 * Writes the snapshot and cursor, extends the retention of what the snapshot reuses when the run
 * asked for it, then reports how the run ended. An interrupted run writes
 * neither: a partial run has moved some container links past changes no manifest records, so the
 * next run must replay from the old links.
 *
 * A run built on an older manifest because the newest could not be read writes neither when any
 * container failed. A failed container keeps its entries from that older manifest, so the snapshot
 * would roll it back past the unreadable one: items added since missing, deleted ones back.
 * Without a cursor the next run reads every container in full again (issue #631).
 *
 * Each write is preceded by a lease check, so a run that lost the mailbox to another operation
 * commits nothing (issue #623).
 */
export async function commit_full_snapshot<
  M extends FullSnapshotManifestShape<E>,
  E,
  G extends BackupContainer,
  R,
  K,
  S,
>(
  target: FullSnapshotBackupTarget<M, E, G, R, K, S>,
  ctx: TenantContext,
  run: FullSnapshotCommitInput<M, E, G>,
): Promise<FullSnapshotBackupResult<M, S>> {
  const { mailbox_id, previous, unreadable_keys, loop, containers } = run;
  const created_at = new Date();
  const { snapshot, writable, counts } = plan_commit(target, run, created_at);
  if (snapshot !== undefined) {
    run.lease.assert_held();
    await target.store.save_manifest(ctx, snapshot, run.lease);
  }
  if (writable) {
    run.lease.assert_held();
    const cursor = target.store.build_cursor({
      mailbox_id,
      links: loop.delta_link_by_container,
      updated_at: created_at.toISOString(),
      head_snapshot_id: snapshot?.snapshot_id ?? previous?.snapshot_id,
    });
    await target.store.save_cursor(ctx, cursor);
  }
  const retention = await extend_full_snapshot_retention(target, {
    ctx,
    lease: run.lease,
    mailbox_id,
    options: run.options,
    extension: run.extension,
    written: snapshot,
    previous,
  });
  const errors = retention?.problem ? [...loop.errors, retention.problem] : loop.errors;
  const interrupted = finish_operation_progress(
    run.options,
    'backup',
    target.names.workload,
    containers.length,
    containers.length,
    loop.interrupted,
  );
  const summary = target.summarize({
    scanned: containers.length,
    skipped: run.skipped,
    changed: counts.changed,
    removed: counts.removed,
    objects_stored: loop.objects_stored,
    snapshot_created: snapshot !== undefined,
    no_snapshot_reason: no_snapshot_reason(run, snapshot),
    warnings: loop.warnings,
    attachments_skipped: loop.attachments_skipped,
    errors,
    healthy: errors.length === 0 && loop.attachments_skipped === 0,
    unreadable_keys,
  });
  return {
    mailbox_id,
    snapshot,
    ...(retention && { retention_extension: retention.report }),
    interrupted,
    summary,
  };
}
