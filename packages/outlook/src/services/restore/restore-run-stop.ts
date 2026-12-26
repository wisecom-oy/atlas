import {
  is_run_fatal_error,
  type RunFatalError,
} from '@wisecom/atlas-core/services/shared/error-classification/run-fatal-error';
import {
  StorageReadFailure,
  stop_restore_on_storage_failure,
} from '@wisecom/atlas-core/services/shared/stored-objects/storage-read-failure';

/**
 * What ends an Outlook restore before its last message: a refusal for the whole mailbox (issue
 * #871), or a failure of the backup storage (issue #1230).
 */
export type RestoreRunStop = RunFatalError | StorageReadFailure;

/** True for an error every later message would meet too. */
export function is_restore_run_stop(err: unknown): err is RestoreRunStop {
  return is_run_fatal_error(err) || err instanceof StorageReadFailure;
}

/** Rejects a restore with what stopped it, after logging the count when storage did. */
export function throw_restore_run_stop(messages_restored: number, stop: RestoreRunStop): never {
  if (stop instanceof StorageReadFailure) {
    return stop_restore_on_storage_failure('Outlook', `${messages_restored} message(s)`, stop);
  }
  throw stop;
}
