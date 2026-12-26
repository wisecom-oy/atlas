import type { OperationControlOptions } from '@wisecom/atlas-types';
import type {
  FullSnapshotRestoreEntrySteps,
  FullSnapshotRestoreNames,
  RestoreContainerMapping,
  RestoreEntryOutcome,
} from '@/services/restore/full-snapshot-restore-target';
import { is_full_snapshot_run_fatal } from '@/services/shared/full-snapshot/full-snapshot-run-fatal';
import { is_active_run_cancelled } from '@/services/shared/graph-traffic/graph-request-context';
import { RestoreWriteRefusals } from '@/services/shared/restore-target/restore-write-refusals';
import {
  list_target_once,
  type TargetListings,
} from '@/services/shared/restore-target/target-listing-once';
import { emit_operation_progress } from '@/services/shared/run-lifecycle/operation-progress';
import {
  find_storage_read_failure,
  stop_restore_on_storage_failure,
} from '@/services/shared/stored-objects/storage-read-failure';
import { append_all } from '@/utils/append-all';

/** What the entry loop did: entries processed, restored and skipped, and the errors it recorded. */
export interface RestoreLoopOutcome {
  readonly processed: number;
  readonly restored: number;
  readonly skipped: number;
  readonly errors: string[];
  readonly interrupted: boolean;
}

/** Run-wide lookups shared by every entry. */
interface RestoreLoopScope<E, X, O extends RestoreEntryOutcome> {
  readonly names: FullSnapshotRestoreNames;
  readonly steps: FullSnapshotRestoreEntrySteps<E, X, O>;
  readonly target_by_source: ReadonlyMap<string, string>;
  /** What each target container holds, or why it could not be listed, loaded once per container. */
  readonly listings: TargetListings<X>;
  /** Tells a refused entry from a missing write grant (issue #1161). */
  readonly refusals: RestoreWriteRefusals;
}

/**
 * Restores one entry into the target container its source container was mapped to. What that
 * container holds is listed once and reused for every entry that targets it; a listing that failed
 * is not repeated, so every entry of that container fails with it (issue #886).
 */
async function restore_mapped_entry<E, X, O extends RestoreEntryOutcome>(
  scope: RestoreLoopScope<E, X, O>,
  entry: E,
): Promise<O> {
  const { container, items } = scope.names;
  const container_id = scope.target_by_source.get(scope.steps.container_of(entry));
  if (container_id === undefined) {
    throw new Error(`source ${container} was not mapped to a target ${container}`);
  }
  const existing = await list_target_once(
    scope.listings,
    container_id,
    `the ${items} in the target ${container}`,
    () => scope.steps.list_existing(container_id),
  );
  return write_entry(scope, entry, container_id, existing);
}

/** Writes one entry, turning a missing grant into its own refusal once the mailbox took a write. */
async function write_entry<E, X, O extends RestoreEntryOutcome>(
  scope: RestoreLoopScope<E, X, O>,
  entry: E,
  container_id: string,
  existing: X,
): Promise<O> {
  try {
    const outcome = await scope.steps.restore_entry(entry, container_id, existing);
    if (outcome.status === 'restored') scope.refusals.record_accepted_write();
    return outcome;
  } catch (err) {
    throw scope.refusals.attribute_item(err);
  }
}

function is_interrupt_requested(control: OperationControlOptions): boolean {
  return control.should_interrupt?.() === true || control.abort_signal?.aborted === true;
}

/** Throws a failure that ends the run: one of storage, a refused mailbox, or a full bucket. */
function throw_if_run_fatal(names: FullSnapshotRestoreNames, restored: number, err: unknown): void {
  const storage_failure = find_storage_read_failure(err);
  // A read that fails after Ctrl+C is the run stopping, like a write cut short by it.
  if (storage_failure !== undefined && !is_active_run_cancelled()) {
    stop_restore_on_storage_failure(
      `${names.workload.charAt(0).toUpperCase()}${names.workload.slice(1)}`,
      `${restored} ${names.item}(s)`,
      storage_failure,
    );
  }
  if (is_full_snapshot_run_fatal(err)) throw err;
}

/** The error line for an entry whose restore failed. */
function failure_line(described_entry: string, err: unknown): string {
  const reason = err instanceof Error ? err.message : String(err);
  return `${described_entry} failed to restore: ${reason}`;
}

/**
 * Restores the given manifest entries in order. A failed entry is recorded and the run continues;
 * auth, licence and storage failures end the run, except a refusal of one entry in a mailbox that
 * accepted another write. Interruption is checked before each entry.
 */
export async function restore_full_snapshot_entries<E, X, O extends RestoreEntryOutcome>(
  names: FullSnapshotRestoreNames,
  steps: FullSnapshotRestoreEntrySteps<E, X, O>,
  entries: readonly E[],
  mapping: Pick<RestoreContainerMapping, 'target_by_source' | 'created'>,
  control: OperationControlOptions,
): Promise<RestoreLoopOutcome> {
  const scope: RestoreLoopScope<E, X, O> = {
    names,
    steps,
    target_by_source: mapping.target_by_source,
    listings: new Map(),
    refusals: new RestoreWriteRefusals(mapping.created > 0),
  };
  const errors: string[] = [];
  let processed = 0;
  let restored = 0;
  let skipped = 0;
  let interrupted = false;

  for (const entry of entries) {
    if (is_interrupt_requested(control)) {
      interrupted = true;
      break;
    }
    processed += 1;
    try {
      const outcome = await restore_mapped_entry(scope, entry);
      if (outcome.status === 'skipped') skipped += 1;
      else restored += 1;
      append_all(errors, steps.partial_error_lines(entry, outcome));
    } catch (err) {
      throw_if_run_fatal(names, restored, err);
      // A write cut short by cancellation is the run stopping. A write that landed anyway is
      // found by its source tag on the next restore (issue #673).
      if (is_active_run_cancelled()) {
        interrupted = true;
        break;
      }
      errors.push(failure_line(steps.describe_entry(entry), err));
    }
    emit_operation_progress(control, {
      operation: 'restore',
      workload: names.workload,
      phase: 'processing',
      processed,
      total: entries.length,
    });
  }

  if (!interrupted) scope.refusals.throw_missing_grant();
  return { processed, restored, skipped, errors, interrupted };
}
