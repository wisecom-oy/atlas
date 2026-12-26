import { classify_download_failure } from '@wisecom/atlas-m365-graph';
import { is_run_fatal_error } from '@wisecom/atlas-core/services/shared/error-classification/run-fatal-error';
import type { RestoreWriteRefusals } from '@wisecom/atlas-core/services/shared/restore-target/restore-write-refusals';
import { logger } from '@wisecom/atlas-core/utils/logger';
import type { DriveWorkload } from '@/drive-ports';
import { DRIVE_WORKLOAD_LABEL } from '@/backup/drive-workload-label';
import {
  type DenialBinding,
  missing_permissions_error,
} from '@/backup/error-classification/enumeration-access-denial';

/**
 * Refusals that apply to every write of a OneDrive or SharePoint restore, so they end it instead of
 * failing one file at a time (issue #871).
 *
 * An `AuthError` already means the credential or a grant was refused. A raw Graph `403` on a
 * restore write counts only when its code names a missing grant (`accessDenied`), the same rule
 * the backup applies since #957, and only while the target has accepted no write of this restore
 * (issue #1161). Any other `403` fails only its own file.
 */

/** The write permissions a restore needs, named in the missing-grant error. */
const RESTORE_WRITE_GRANT: Readonly<Record<DriveWorkload, DenialBinding>> = {
  onedrive: { workload: 'onedrive', read_permissions: ['Files.ReadWrite.All'] },
  sharepoint: {
    workload: 'sharepoint',
    read_permissions: ['Sites.ReadWrite.All'],
    grant_alternative: 'a Sites.Selected grant with the write role on this site',
  },
};

/** True for a failure that can refuse every write of the restore, not just this file's. */
export function is_restore_run_refusal(err: unknown): boolean {
  if (is_run_fatal_error(err)) return true;
  return classify_download_failure(err) === 'missing_permission';
}

/** What a refused restore write was for: a file, or a folder that files need. */
export type RefusedRestoreWrite = 'file' | 'folder';

/**
 * The failure to record for one file or folder of a restore. Throws the typed error instead when
 * the failure ends the run: a rejected credential, or a missing grant as `refusals` tells it from
 * the refusal of one item.
 */
export function restore_write_failure(
  workload: DriveWorkload,
  refusals: RestoreWriteRefusals,
  write: RefusedRestoreWrite,
  err: unknown,
): unknown {
  const typed = typed_restore_refusal(workload, err);
  const failure =
    write === 'folder' ? refusals.attribute_container(typed) : refusals.attribute_item(typed);
  if (is_run_fatal_error(failure)) throw failure;
  return failure;
}

/** A raw missing-grant `403` as its typed error naming the write permissions; others unchanged. */
function typed_restore_refusal(workload: DriveWorkload, err: unknown): unknown {
  if (is_run_fatal_error(err)) return err;
  if (classify_download_failure(err) !== 'missing_permission') return err;
  return missing_permissions_error(RESTORE_WRITE_GRANT[workload], err, 'for a restore write');
}

/**
 * Logs how many files were restored before a run refusal stopped the restore, then rethrows it.
 * The files before it are in the target and were each logged as restored.
 */
export function stop_restore_on_refusal(
  workload: DriveWorkload,
  files_restored: number,
  err: unknown,
): never {
  logger.warn(
    `${DRIVE_WORKLOAD_LABEL[workload]} restore stopped after ${files_restored} file(s) restored: ` +
      'Microsoft Graph refused the restore for the whole target.',
  );
  throw err;
}
