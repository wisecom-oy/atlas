import { UnreadableContentError, type TenantContext } from '@wisecom/atlas-types';
import { is_absent_object_error } from '@/services/shared/error-classification/absent-object';
import { compute_content_digests } from '@/services/shared/stored-objects/content-digests';

/**
 * Reads one content object, decrypts it and checks its plaintext against the recorded SHA-256.
 *
 * A missing object, a failed decryption and a mismatch each throw an `UnreadableContentError`: they
 * describe this object alone, so an export can report it and carry on. Any other storage error
 * propagates, because it says nothing about the object and every later read would fail the same
 * way. A wrong passphrase never reaches here; it fails the key unwrap when the context is created.
 * Messages carry no storage key: the caller names the item instead.
 */
export async function read_verified_content(
  ctx: TenantContext,
  storage_key: string,
  checksum: string,
): Promise<Buffer> {
  let ciphertext: Buffer;
  try {
    ciphertext = await ctx.storage.get(storage_key);
  } catch (err) {
    if (is_absent_object_error(err)) {
      throw new UnreadableContentError('object is missing from storage', { cause: err });
    }
    throw err;
  }
  let plaintext: Buffer;
  try {
    plaintext = ctx.decrypt(ciphertext, storage_key);
  } catch (err) {
    throw new UnreadableContentError('object does not decrypt', { cause: err });
  }
  if (compute_content_digests(ctx, plaintext).checksum !== checksum) {
    throw new UnreadableContentError('object does not match its recorded checksum');
  }
  return plaintext;
}
