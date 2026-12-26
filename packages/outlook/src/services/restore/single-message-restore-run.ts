import type { RestoreResult } from '@wisecom/atlas-types';
import { get_active_abort_signal } from '@wisecom/atlas-core/services/shared/graph-traffic/graph-request-context';
import { find_storage_read_failure } from '@wisecom/atlas-core/services/shared/stored-objects/storage-read-failure';
import {
  emit_operation_progress,
  finish_operation_progress,
} from '@wisecom/atlas-core/services/shared/run-lifecycle/operation-progress';
import { open_restore_root } from '@/services/restore/restore-destination';
import { restore_single_message } from '@/services/restore/restore-execution-orchestrator';
import { throw_restore_run_stop } from '@/services/restore/restore-run-stop';
import type { SingleMessageRestoreRun } from '@/services/restore/mailbox-restore-run';

/** The result of a restore that restored nothing. */
export function empty_restore_result(snapshot_id: string, interrupted = false): RestoreResult {
  return {
    snapshot_id,
    restored_count: 0,
    attachment_count: 0,
    error_count: 0,
    attachment_error_count: 0,
    errors: [],
    verification_warnings: [],
    messages: [],
    restore_folder_name: '',
    outcome_unknown: [],
    interrupted,
  };
}

/** Restores the one message `message_ref` named, reporting progress as a run of one item. */
export async function restore_message_run(run: SingleMessageRestoreRun): Promise<RestoreResult> {
  const { options, entry } = run;
  if (options.should_interrupt?.() === true || options.abort_signal?.aborted === true) {
    emit_operation_progress(options, {
      operation: 'restore',
      workload: 'outlook',
      phase: 'interrupted',
      processed: 0,
      total: 1,
    });
    return empty_restore_result(run.snapshot_id, true);
  }
  emit_operation_progress(options, {
    operation: 'restore',
    workload: 'outlook',
    phase: 'processing',
    processed: 0,
    total: 1,
    current: entry.subject ?? entry.object_id,
  });
  const root = await open_restore_root(run, options.destination);
  const result = await restore_single_message(run, root).catch(stop_on_storage_failure);
  // The signal is read too: a caller that passes only `abort_signal` stopped the attachment
  // uploads of this message, and the run is interrupted though the message landed.
  const interrupted = finish_operation_progress(
    options,
    'restore',
    'outlook',
    1,
    1,
    was_aborted(options.abort_signal),
  );
  return { ...result, interrupted };
}

/**
 * Rejects with the storage error when a read of the message failed. Nothing was created then, so a
 * run that was cancelled by that time rejects with the cancellation instead and ends as interrupted.
 */
function stop_on_storage_failure(err: unknown): never {
  const failure = find_storage_read_failure(err);
  if (failure === undefined) throw err;
  get_active_abort_signal()?.throwIfAborted();
  return throw_restore_run_stop(0, failure);
}

/**
 * Reads the signal at the moment of the call. A plain `signal.aborted` check after an earlier
 * early return is narrowed to false by the compiler, though the signal can fire in between.
 */
function was_aborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}
