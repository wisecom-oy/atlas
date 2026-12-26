import {
  has_storage_error_code,
  read_storage_http_status,
} from '@/services/shared/error-classification/storage-error-fields';

/** Whether the backend declined because it does not implement the operation: HTTP 501 or 405. */
export function is_unsupported_storage_operation(err: unknown): boolean {
  const status = read_storage_http_status(err);
  return (
    status === 501 ||
    status === 405 ||
    has_storage_error_code(err, ['NotImplemented', 'MethodNotAllowed'])
  );
}
