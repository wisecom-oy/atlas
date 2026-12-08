import {
  DeleteObjectCommand,
  GetObjectLegalHoldCommand,
  GetObjectRetentionCommand,
  S3ServiceException,
  type S3Client,
} from '@aws-sdk/client-s3';
import { ObjectLockRetainedError } from '@wisecom/atlas-types';
import { is_object_lock_refusal } from '@/adapters/error-classification/s3-error-classifier';

/** Deletes an object or a specific version, preserving the original failure unless a lock is found. */
export async function delete_object(
  client: S3Client,
  bucket: string,
  key: string,
  version_id?: string,
): Promise<void> {
  const input = {
    Bucket: bucket,
    Key: key,
    ...(version_id !== undefined ? { VersionId: version_id } : {}),
  };
  try {
    await client.send(new DeleteObjectCommand(input));
  } catch (err) {
    if (
      is_object_lock_refusal(err) ||
      (version_id !== undefined &&
        err instanceof S3ServiceException &&
        err.$metadata.httpStatusCode === 403 &&
        (await has_active_version_lock(client, bucket, key, version_id)))
    ) {
      throw new ObjectLockRetainedError(key, { cause: err });
    }
    throw err instanceof Error ? err : new Error(String(err));
  }
}

/** Checks for positive evidence of an active lock on the exact version refused by S3. */
export async function has_active_version_lock(
  client: S3Client,
  bucket: string,
  key: string,
  version_id: string,
): Promise<boolean> {
  const input = { Bucket: bucket, Key: key, VersionId: version_id };
  // Each read can be denied independently. Without positive evidence the delete failure stands.
  const retention = await client.send(new GetObjectRetentionCommand(input)).catch(() => undefined);
  const retain_until = retention?.Retention?.RetainUntilDate;
  if (retain_until instanceof Date && retain_until.getTime() > Date.now()) return true;

  const legal_hold = await client.send(new GetObjectLegalHoldCommand(input)).catch(() => undefined);
  return legal_hold?.LegalHold?.Status === 'ON';
}
