import { is_absent_object_error } from '@wisecom/atlas-core/services/shared/error-classification/absent-object';
import {
  StorageReadFailure,
  find_storage_read_failure,
  stop_restore_on_storage_failure,
} from '@wisecom/atlas-core/services/shared/stored-objects/storage-read-failure';
import { classify_stored_read_failure } from '@wisecom/atlas-core/services/shared/stored-objects/stored-read-failure';
import { UnreadableContentError } from '@wisecom/atlas-types';
import { DRIVE_WORKLOAD_LABEL } from '@/backup/drive-workload-label';
import type { DriveWorkload } from '@/drive-ports';
import { stop_restore_on_refusal } from '@/restore/restore-run-refusal';

export const MISSING_OBJECT_REASON = 'stored object is missing';

/**
 * Sorts an error met while the bytes of one stored file were read: damage to that file alone, or a
 * failure of storage, which every later file would meet too.
 */
export function restore_read_failure(err: unknown): UnreadableContentError | StorageReadFailure {
  if (is_absent_object_error(err)) {
    return new UnreadableContentError(MISSING_OBJECT_REASON, { cause: err });
  }
  const failure = classify_stored_read_failure(err);
  if (!(failure instanceof UnreadableContentError)) return new StorageReadFailure(failure);
  return new UnreadableContentError(`stored ${failure.message}`, { cause: err });
}

/**
 * Ends a restore on a failure of the whole run: logs how many files were restored before it, then
 * throws the storage error, or the refusal of every restore write.
 */
export function stop_failed_restore(
  workload: DriveWorkload,
  files_restored: number,
  err: unknown,
): never {
  const failure = find_storage_read_failure(err);
  if (failure === undefined) return stop_restore_on_refusal(workload, files_restored, err);
  return stop_restore_on_storage_failure(
    DRIVE_WORKLOAD_LABEL[workload],
    `${files_restored} file(s)`,
    failure,
  );
}
