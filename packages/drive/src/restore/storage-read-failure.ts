import { is_absent_object_error } from '@wisecom/atlas-core/services/shared/error-classification/absent-object';
import { classify_stored_read_failure } from '@wisecom/atlas-core/services/shared/stored-objects/stored-read-failure';
import { logger } from '@wisecom/atlas-core/utils/logger';
import { UnreadableContentError } from '@wisecom/atlas-types';
import { DRIVE_WORKLOAD_LABEL } from '@/backup/drive-workload-label';
import type { DriveWorkload } from '@/drive-ports';
import { stop_restore_on_refusal } from '@/restore/restore-run-refusal';

export const MISSING_OBJECT_REASON = 'stored object is missing';

/**
 * Marks an error as a failure of storage at the place where the stored bytes are read (issue #1225).
 *
 * A streamed file is read inside its own upload, so one catch meets storage and Microsoft Graph
 * errors, and a dropped connection is a bare `ECONNRESET` from either. Only the read knows which it
 * was. The marker stays inside a restore: the run rejects with `storage_error`.
 */
export class StorageReadFailure extends Error {
  constructor(readonly storage_error: unknown) {
    super('Storage failed while a stored file was read', { cause: storage_error });
  }
}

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

/** Rethrows the storage failure in `err` or its causes. Returns when there is none. */
export function throw_if_storage_read_failed(err: unknown): void {
  const failure = find_storage_read_failure(err);
  if (failure !== undefined) throw failure;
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
  logger.warn(
    `${DRIVE_WORKLOAD_LABEL[workload]} restore stopped after ${files_restored} file(s) restored: ` +
      'the backup storage could not be read.',
  );
  throw failure.storage_error;
}

function find_storage_read_failure(err: unknown): StorageReadFailure | undefined {
  const seen = new Set<Error>();
  for (let link = err; link instanceof Error && !seen.has(link); link = link.cause) {
    if (link instanceof StorageReadFailure) return link;
    seen.add(link);
  }
  return undefined;
}
