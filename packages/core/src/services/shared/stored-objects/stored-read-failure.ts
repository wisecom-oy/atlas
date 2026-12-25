import {
  StorageUnavailableError,
  UnreadableContentError,
  UnsupportedFormatVersionError,
} from '@wisecom/atlas-types';
import { is_absent_object_error } from '@/services/shared/error-classification/absent-object';
import { is_unanswered_request } from '@/services/shared/error-classification/unanswered-request';
import { TruncatedObjectError } from '@/services/shared/object-streaming/stream-decrypt';
import { is_gcm_auth_failure } from '@/utils/gcm-auth';

/**
 * The AWS SDK's report that a body does not match the checksum S3 holds for the object. It is a
 * plain `Error` with no code, so its text is the only signal available.
 */
const RESPONSE_CHECKSUM_MISMATCH =
  /^Checksum mismatch: expected ".*" but received ".*" in response header "x-amz-checksum-/;

/**
 * Sorts an error met while reading one stored object into the object's own damage or a failure of
 * storage (issue #1209).
 *
 * Damage comes back as an `UnreadableContentError`, which an export reports for that item before it
 * goes on: the object is missing, cut short, altered, or in a newer format. A connection that broke
 * after the response had started comes back as a `StorageUnavailableError`: the S3 client raises
 * that type only until the headers arrive, and the body then fails with a bare socket error. Any
 * other error, such as a `403` or a `5xx`, comes back as it is.
 */
export function classify_stored_read_failure(err: unknown): unknown {
  if (err instanceof UnreadableContentError) return err;
  if (is_absent_object_error(err)) {
    return new UnreadableContentError('object is missing from storage', { cause: err });
  }
  if (err instanceof Error && RESPONSE_CHECKSUM_MISMATCH.test(err.message)) {
    return new UnreadableContentError('object does not match the checksum storage holds for it', {
      cause: err,
    });
  }
  if (err instanceof UnsupportedFormatVersionError) return undecryptable_content(err);
  if (is_gcm_auth_failure(err) || err instanceof TruncatedObjectError) {
    return undecryptable_content(err);
  }
  if (is_unanswered_request(err)) {
    return new StorageUnavailableError(
      `The connection to storage broke while an object was read: ${err.message}`,
      1,
      { cause: err },
    );
  }
  return err;
}

/** The damage a failed decryption shows. A newer format keeps its text, which names the remedy. */
export function undecryptable_content(err: unknown): UnreadableContentError {
  const reason =
    err instanceof UnsupportedFormatVersionError ? err.message : 'object does not decrypt';
  return new UnreadableContentError(reason, { cause: err });
}
