import { UnreadableObjectsError, type TenantContext } from '@wisecom/atlas-types';
import { is_absent_object_error } from '@/services/shared/error-classification/absent-object';
import { compute_content_digests } from '@/services/shared/stored-objects/content-digests';

/**
 * Reads one stored item a snapshot references, decrypts it and checks it against the SHA-256 the
 * snapshot recorded, for a read that hands the item to a caller.
 *
 * A missing object, ciphertext that fails authentication and a checksum mismatch each reject with
 * `UnreadableObjectsError` naming the key: the snapshot lists the item, so its absence is damage,
 * not a miss, and the key is what `quarantine` and an operator need. Any other storage error
 * propagates unchanged, because it says nothing about this object. Nothing is returned before the
 * whole object has authenticated and matched.
 */
export async function read_stored_item(
  ctx: TenantContext,
  storage_key: string,
  checksum: string,
): Promise<Buffer> {
  let ciphertext: Buffer;
  try {
    ciphertext = await ctx.storage.get(storage_key);
  } catch (err) {
    if (is_absent_object_error(err)) throw unreadable('is missing', storage_key, err);
    throw err;
  }
  let plaintext: Buffer;
  try {
    plaintext = ctx.decrypt(ciphertext, storage_key);
  } catch (err) {
    throw unreadable('does not decrypt', storage_key, err);
  }
  if (compute_content_digests(ctx, plaintext).checksum !== checksum) {
    throw unreadable('does not match its recorded checksum', storage_key);
  }
  return plaintext;
}

/** Reads a stored item that holds a JSON object, rejecting anything else as damaged. */
export async function read_stored_json_object(
  ctx: TenantContext,
  storage_key: string,
  checksum: string,
): Promise<Record<string, unknown>> {
  const plaintext = await read_stored_item(ctx, storage_key, checksum);
  let parsed: unknown;
  try {
    parsed = JSON.parse(plaintext.toString('utf8'));
  } catch (err) {
    throw unreadable('is not valid JSON', storage_key, err);
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw unreadable('is not a JSON object', storage_key);
  }
  return parsed as Record<string, unknown>;
}

function unreadable(reason: string, storage_key: string, cause?: unknown): UnreadableObjectsError {
  return new UnreadableObjectsError(
    `A stored item ${reason}`,
    [storage_key],
    cause === undefined ? undefined : { cause },
  );
}
