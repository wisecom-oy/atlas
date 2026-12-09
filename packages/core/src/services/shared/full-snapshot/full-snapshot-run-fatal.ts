import { is_run_fatal_error } from '@/services/shared/error-classification/run-fatal-error';
import { find_storage_full_error } from '@/services/shared/error-classification/storage-full';

/**
 * Errors that end a Contacts or Calendar run rather than fail one item: a refusal of every further
 * Graph call for the mailbox (`AuthError`, `MailboxNotLicensedError`), or a full bucket.
 */
export function is_full_snapshot_run_fatal(err: unknown): boolean {
  return is_run_fatal_error(err) || find_storage_full_error(err) !== undefined;
}
