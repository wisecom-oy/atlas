import { UnreadableContentError, type TenantContext } from '@wisecom/atlas-types';
import { compute_content_digests } from '@/services/shared/stored-objects/content-digests';
import {
  classify_stored_read_failure,
  undecryptable_content,
} from '@/services/shared/stored-objects/stored-read-failure';

/**
 * Reads and decrypts one content object without comparing a checksum.
 *
 * A missing object, one that arrives altered, and a failed decryption each throw an
 * `UnreadableContentError`: they describe this object alone, so an export can report it and carry
 * on. Any other storage error propagates, because it says nothing about the object and every later
 * read would fail the same way; a connection that broke mid-object is a `StorageUnavailableError`.
 * A wrong passphrase never reaches here; it fails the key unwrap when the context is created.
 * Messages carry no storage key: the caller names the item instead.
 */
export async function read_decrypted_content(
  ctx: TenantContext,
  storage_key: string,
): Promise<Buffer> {
  let ciphertext: Buffer;
  try {
    ciphertext = await ctx.storage.get(storage_key);
  } catch (err) {
    throw classify_stored_read_failure(err);
  }
  try {
    return ctx.decrypt(ciphertext, storage_key);
  } catch (err) {
    throw undecryptable_content(err);
  }
}

/**
 * Reads one content object with {@link read_decrypted_content} and checks its plaintext against the
 * recorded SHA-256. A mismatch throws an `UnreadableContentError` too.
 */
export async function read_verified_content(
  ctx: TenantContext,
  storage_key: string,
  checksum: string,
): Promise<Buffer> {
  const plaintext = await read_decrypted_content(ctx, storage_key);
  if (compute_content_digests(ctx, plaintext).checksum !== checksum) {
    throw new UnreadableContentError('object does not match its recorded checksum');
  }
  return plaintext;
}
