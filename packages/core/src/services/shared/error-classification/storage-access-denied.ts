import {
  has_storage_error_code,
  read_storage_http_status,
} from '@/services/shared/error-classification/storage-error-fields';
import {
  find_storage_full_error,
  is_storage_capacity_refusal,
} from '@/services/shared/error-classification/storage-full';

/**
 * Whether a storage error is a permission refusal: HTTP 403 or the S3 `AccessDenied` code.
 *
 * Reads structured fields only, the same rule as `is_access_denied` in the S3 adapter, which core
 * cannot import. The message is never read (issue #658).
 */
export function is_storage_access_denied(err: unknown): boolean {
  if (find_storage_full_error(err) || is_storage_capacity_refusal(err)) return false;
  return has_storage_error_code(err, ['AccessDenied']) || read_storage_http_status(err) === 403;
}
