import {
  add_stream_to_archive,
  ArchiveEntryAbortedError,
} from '@wisecom/atlas-core/services/shared/save-archive/archive-stream-entry';
import type { FileArchive } from '@wisecom/atlas-core/services/shared/save-archive/file-save-zip-writer';
import {
  stream_sha256_from_storage,
  stream_verified_plaintext,
} from '@wisecom/atlas-core/services/shared/object-streaming/stream-decrypt';
import { classify_stored_read_failure } from '@wisecom/atlas-core/services/shared/stored-objects/stored-read-failure';
import { UnreadableContentError, type TenantContext } from '@wisecom/atlas-types';
import { is_storage_failure } from '@/backup/error-classification/storage-failure';
import type { DriveManifestEntry } from '@/drive-ports';
import { verify_streaming_checksum } from '@/restore/streaming-restore';

/**
 * Saves one large entry into the archive without holding its plaintext, returning whether it was
 * written.
 *
 * A zip entry cannot be withdrawn once its bytes have gone out, so the object is verified before
 * anything is written: a first pass checks the GCM tag and the manifest checksum, and a failure
 * there is a per-file skip exactly as on the buffered path. The second pass streams the plaintext
 * into the archive and checks it against the first pass digest, so an object that changed between
 * the two reads aborts the archive rather than completing a wrong entry (issue #617). The price is
 * reading and decrypting the object twice.
 *
 * A storage failure in either pass is thrown as itself and ends the export (issue #1209).
 */
export async function save_streamed_entry(
  ctx: TenantContext,
  file_archive: FileArchive,
  entry: DriveManifestEntry,
  skip_integrity: boolean,
  integrity_failures: string[],
): Promise<boolean> {
  const storage_key = entry.storage_key!;
  const sha256_hex = await hash_stored_content(ctx, storage_key);
  if (!skip_integrity && !verify_streaming_checksum(entry, sha256_hex)) {
    integrity_failures.push(entry.file_id);
    return false;
  }
  try {
    await add_stream_to_archive(
      file_archive,
      entry.parent_path,
      entry.file_name,
      stream_verified_plaintext(ctx, storage_key, sha256_hex, entry.file_name),
    );
  } catch (err) {
    throw storage_failure_behind_abort(err) ?? err;
  }
  return true;
}

/** Hashes the stored plaintext, throwing damage to the object as an `UnreadableContentError`. */
async function hash_stored_content(ctx: TenantContext, storage_key: string): Promise<string> {
  try {
    return await stream_sha256_from_storage(ctx, storage_key);
  } catch (err) {
    throw classify_stored_read_failure(err);
  }
}

/**
 * The storage failure that cut a half-written entry short, or undefined for any other cause.
 *
 * It replaces the `ArchiveEntryAbortedError` around it, so a caller meets the same error whether
 * storage failed before the zip entry began or after. An object damaged between the two passes
 * keeps the wrapper: as an `UnreadableContentError` it would read as one skipped file, and the
 * archive cannot go on.
 */
function storage_failure_behind_abort(err: unknown): unknown {
  if (!(err instanceof ArchiveEntryAbortedError)) return undefined;
  const failure = classify_stored_read_failure(err.cause);
  if (failure instanceof UnreadableContentError) return undefined;
  return is_storage_failure(failure) ? failure : undefined;
}
