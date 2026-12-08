import { StorageFullError } from '@wisecom/atlas-types';
import {
  has_storage_error_code,
  read_storage_http_status,
} from '@/services/shared/error-classification/storage-error-fields';

const CAPACITY_CODES = ['XMinioStorageFull', 'InsufficientStorage', 'QuotaExceeded'];

/** Finds a capacity error through storage or operation wrappers, including cyclic causes. */
export function find_storage_full_error(err: unknown): StorageFullError | undefined {
  const seen = new Set<Error>();
  while (err instanceof Error && !seen.has(err)) {
    if (err instanceof StorageFullError) return err;
    seen.add(err);
    err = err.cause;
  }
  return undefined;
}

/** Keeps a capacity refusal from being downgraded to an item failure or an optional warning. */
export function throw_if_storage_full(err: unknown): void {
  const capacity = find_storage_full_error(err);
  if (capacity) throw capacity;
}

/** Detects explicit capacity refusals. A generic size limit or 5xx gives no capacity evidence. */
export function is_storage_capacity_refusal(err: unknown): boolean {
  if (read_storage_http_status(err) === 507 || has_storage_error_code(err, CAPACITY_CODES))
    return true;
  if (!has_storage_error_code(err, ['EntityTooLarge']) || !err || typeof err !== 'object')
    return false;
  const fields = err as { message?: unknown; Message?: unknown };
  const detail = fields.message ?? fields.Message;
  // Some backends use EntityTooLarge for quota as well as for a single object's size limit.
  return (
    typeof detail === 'string' &&
    /\b(?:quota (?:has been |was |is )?(?:exceeded|reached)|(?:exceed(?:s|ed)?|reach(?:es|ed)?) (?:the |its )?(?:(?:bucket|user|storage|account) )?quota)\b/i.test(
      detail,
    )
  );
}
