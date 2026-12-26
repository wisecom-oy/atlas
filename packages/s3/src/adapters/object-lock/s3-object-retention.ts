import {
  GetObjectRetentionCommand,
  PutObjectRetentionCommand,
  type S3Client,
} from '@aws-sdk/client-s3';
import type { StorageObjectRetention } from '@wisecom/atlas-types';
import { has_storage_error_code } from '@wisecom/atlas-core/services/shared/error-classification/storage-error-fields';

/**
 * Reads the retention of an object's current version; undefined when it carries none.
 *
 * `HeadObject` returns the same fields, but it leaves them out when the credentials lack
 * `s3:GetObjectRetention`, which reads as an unlocked object. This request is refused instead.
 */
export async function read_object_retention(
  client: S3Client,
  bucket: string,
  key: string,
): Promise<StorageObjectRetention | undefined> {
  try {
    const response = await client.send(new GetObjectRetentionCommand({ Bucket: bucket, Key: key }));
    const { Mode: mode, RetainUntilDate: retain_until } = response.Retention ?? {};
    return mode === undefined || retain_until === undefined ? undefined : { mode, retain_until };
  } catch (err) {
    // AWS answers this with HTTP 404 and MinIO with 400, so only the code tells it from a missing key.
    if (has_storage_error_code(err, ['NoSuchObjectLockConfiguration'])) return undefined;
    throw err;
  }
}

/** Sets the retention of an object's current version. Never asks for a governance bypass. */
export async function set_object_retention(
  client: S3Client,
  bucket: string,
  key: string,
  { mode, retain_until }: StorageObjectRetention,
): Promise<void> {
  await client.send(
    new PutObjectRetentionCommand({
      Bucket: bucket,
      Key: key,
      Retention: { Mode: mode, RetainUntilDate: retain_until },
    }),
  );
}
