import { AuthError, MailboxNotLicensedError } from '@wisecom/atlas-types';
import { find_storage_full_error } from '@wisecom/atlas-core/services/shared/storage-full';

/** Errors that prevent the backup of any further item. */
export function is_run_fatal(err: unknown): boolean {
  return (
    err instanceof AuthError ||
    err instanceof MailboxNotLicensedError ||
    find_storage_full_error(err) !== undefined
  );
}
