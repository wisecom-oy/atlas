import { compute_content_digests } from '@wisecom/atlas-core/services/shared/stored-objects/content-digests';
import { stream_to_content_addressed_storage } from '@wisecom/atlas-core/services/shared/object-streaming/stream-encrypt-upload';
import {
  assert_listed_size_fits_part_limit,
  MultipartPartLimitError,
  PartLimitBreach,
} from '@wisecom/atlas-core/services/shared/object-streaming/multipart-part-plan';
import { assert_transferred_size, size_checked_chunks } from '@/backup/download/download-integrity';
import { LARGE_FILE_THRESHOLD } from '@/backup/content-capture/large-file-threshold';
import type { DriveDeltaItem, DriveFileVersion } from '@/drive-ports';
import type { VersionContentScope } from '@/versioning/version-capture-scope';

export interface StoredVersionContent {
  readonly checksum: string;
  readonly storage_key: string;
  readonly deduplicated: boolean;
}

/**
 * Wraps a failure that came from Graph rather than from object storage.
 *
 * The distinction is load-bearing: a Graph failure is classified (an expired version is expected,
 * anything else blocks the watermark so the next run retries), whereas a storage failure must keep
 * propagating as it always has.
 */
export class VersionDownloadError extends Error {
  constructor(readonly source: unknown) {
    super('Version download failed');
    this.name = 'VersionDownloadError';
  }
}

/**
 * Stores one historical version's content, content-addressed.
 *
 * Versions at or above {@link LARGE_FILE_THRESHOLD} are streamed through a staging key so the
 * bytes are never held whole; smaller ones take the single PUT. A version has no size ceiling of
 * its own, so without the streamed path a large file's history is the easiest way to exhaust the
 * heap.
 *
 * Both paths check the transferred byte count against the size Graph listed for the version before
 * anything is committed, so a truncated download is never stored as a complete version
 * (issue #616).
 *
 * @throws VersionDownloadError when the bytes could not be read from Graph, or did not add up to
 * the version's size (a `DownloadIntegrityError` source, or a `MultipartPartLimitError` when the
 * stream ran past what its upload was planned for).
 * @throws MultipartPartLimitError when the version's listed size is too large to store.
 */
export async function store_version_content(
  scope: VersionContentScope,
  item: DriveDeltaItem,
  version: DriveFileVersion,
): Promise<StoredVersionContent> {
  if (version.size_bytes >= LARGE_FILE_THRESHOLD) {
    return await store_streamed(scope, item, version);
  }
  return await store_buffered(scope, item, version);
}

async function store_streamed(
  scope: VersionContentScope,
  item: DriveDeltaItem,
  version: DriveFileVersion,
): Promise<StoredVersionContent> {
  const { keys, ctx, owner_id, abort_signal } = scope;
  // Before the download opens: a stream refused before its first read is never closed (#925).
  assert_listed_size_fits_part_limit(version.size_bytes);
  const chunks = await open_version_stream(scope, item, version);

  let result: Awaited<ReturnType<typeof stream_to_content_addressed_storage>>;
  try {
    result = await stream_to_content_addressed_storage(
      ctx,
      tag_source_errors(
        size_checked_chunks(chunks, version_label(item, version), version.size_bytes),
        abort_signal,
      ),
      {
        staging_key: keys.staging_key(owner_id, item.item_id),
        build_data_key: (content_name) => keys.data_key(owner_id, content_name),
        data_scope: keys.data_prefix_for(owner_id),
        listed_bytes: version.size_bytes,
      },
    );
  } catch (err) {
    throw tag_stream_overflow(err);
  }

  return {
    checksum: result.checksum,
    storage_key: result.storage_key,
    deduplicated: result.deduplicated,
  };
}

async function store_buffered(
  scope: VersionContentScope,
  item: DriveDeltaItem,
  version: DriveFileVersion,
): Promise<StoredVersionContent> {
  const { keys, connector, ctx, owner_id, abort_signal } = scope;
  let content: Buffer;
  try {
    content = await connector.download_file_version(
      item.drive_id,
      item.item_id,
      version.version_id,
      version.size_bytes,
    );
    assert_transferred_size(version_label(item, version), content.length, version.size_bytes);
  } catch (err) {
    throw as_version_download_failure(err, abort_signal);
  }

  const { checksum, content_name } = compute_content_digests(ctx, content);
  const storage_key = keys.data_key(owner_id, content_name);
  const deduplicated = await ctx.storage.exists(storage_key);
  if (!deduplicated) await ctx.storage.put(storage_key, ctx.encrypt(content, storage_key));

  return { checksum, storage_key, deduplicated };
}

/**
 * A version stream longer than its listed size is a bad download, not a storage failure: the
 * version is failed for this run and retried, as a short stream is.
 */
function tag_stream_overflow(err: unknown): unknown {
  const overflowed =
    err instanceof MultipartPartLimitError && err.breach === PartLimitBreach.STREAM_OVERFLOW;
  return overflowed ? new VersionDownloadError(err) : err;
}

/** Names one version in an integrity error, so the log says which version came up short. */
function version_label(item: DriveDeltaItem, version: DriveFileVersion): string {
  return `${item.item_id} version ${version.version_id}`;
}

/**
 * The failure of a version read: a `VersionDownloadError`, or the cancellation itself when the run
 * was cancelled, which is not a version Graph failed to serve.
 */
function as_version_download_failure(err: unknown, abort_signal: AbortSignal | undefined): unknown {
  return abort_signal?.aborted === true ? abort_signal.reason : new VersionDownloadError(err);
}

async function open_version_stream(
  scope: VersionContentScope,
  item: DriveDeltaItem,
  version: DriveFileVersion,
): Promise<AsyncIterable<Buffer>> {
  try {
    return await scope.connector.stream_file_version(
      item.drive_id,
      item.item_id,
      version.version_id,
      version.size_bytes,
    );
  } catch (err) {
    throw as_version_download_failure(err, scope.abort_signal);
  }
}

/**
 * Re-labels mid-transfer read failures so storage failures stay distinguishable, and closes the
 * source when the consumer stops.
 *
 * A manually driven iterator is not closed by the `for await` that consumes this generator, so an
 * upload that failed part way left the download running with nobody reading it (issue #344). The
 * `finally` runs on a consumer failure, an early `break` and normal completion alike.
 */
async function* tag_source_errors(
  chunks: AsyncIterable<Buffer>,
  abort_signal?: AbortSignal,
): AsyncGenerator<Buffer> {
  const iterator = chunks[Symbol.asyncIterator]();
  try {
    while (true) {
      // A cancelled run stops here between chunks: throwing runs the `finally` below, which closes
      // the stream and drops the connection (issue #344). A read that is pending when the run is
      // cancelled ends because the connector closes the stream with the run (issue #1135).
      abort_signal?.throwIfAborted();
      let next: IteratorResult<Buffer>;
      try {
        next = await iterator.next();
      } catch (err) {
        throw as_version_download_failure(err, abort_signal);
      }
      if (next.done === true) return;
      yield next.value;
    }
  } finally {
    // Best effort: closing the source must not replace the failure that got us here.
    await iterator.return?.().catch(() => undefined);
  }
}
