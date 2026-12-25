import { describe, expect, it } from 'vitest';
import {
  StorageFullError,
  StorageUnavailableError,
  UnreadableContentError,
  UnsupportedFormatVersionError,
} from '@wisecom/atlas-types';
import { TruncatedObjectError } from '@/services/shared/object-streaming/stream-decrypt';
import { classify_stored_read_failure } from '@/services/shared/stored-objects/stored-read-failure';

/** An error with the fields the AWS SDK or Node sets on it. */
function failure(message: string, fields: Record<string, unknown> = {}): Error {
  return Object.assign(new Error(message), fields);
}

describe('classify_stored_read_failure (issue #1209)', () => {
  it.each([
    ['a missing object', failure('gone', { name: 'NoSuchKey' }), 'object is missing from storage'],
    [
      'a failed GCM tag',
      failure('Unsupported state or unable to authenticate data'),
      'object does not decrypt',
    ],
    ['an object cut short', new TruncatedObjectError('10 bytes'), 'object does not decrypt'],
    ['a newer format', new UnsupportedFormatVersionError('upgrade Atlas'), 'upgrade Atlas'],
    [
      'a body that fails the S3 checksum',
      failure(
        'Checksum mismatch: expected "AAAAAA==" but received "ULDqsQ==" in response header "x-amz-checksum-crc32".',
      ),
      'object does not match the checksum storage holds for it',
    ],
  ])('names %s as damage to that object', (_label, err, message) => {
    const classified = classify_stored_read_failure(err);

    expect(classified).toBeInstanceOf(UnreadableContentError);
    expect(classified).toMatchObject({ message, cause: err });
  });

  it.each([
    ['a dropped connection', failure('aborted', { code: 'ECONNRESET' })],
    ['a timeout', failure('timed out', { name: 'TimeoutError' })],
  ])('names %s as unavailable storage', (_label, err) => {
    const classified = classify_stored_read_failure(err);

    expect(classified).toBeInstanceOf(StorageUnavailableError);
    expect(classified).toMatchObject({ cause: err });
  });

  it.each([
    ['damage already named', new UnreadableContentError('stored message is not valid JSON')],
    ['unavailable storage', new StorageUnavailableError('no answer', 3)],
    ['full storage', new StorageFullError()],
    ['a 403', failure('no', { name: 'AccessDenied', $metadata: { httpStatusCode: 403 } })],
    ['a 5xx', failure('no', { name: 'InternalError', $metadata: { httpStatusCode: 500 } })],
    ['an error it does not know', failure('Checksum mismatch for report.docx')],
  ])('returns %s as it is', (_label, err) => {
    expect(classify_stored_read_failure(err)).toBe(err);
  });
});
