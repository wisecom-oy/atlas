import { logger } from '@wisecom/atlas-core/utils/logger';
import { stream_to_content_addressed_storage } from '@wisecom/atlas-core/services/shared/object-streaming/stream-encrypt-upload';
import { assert_listed_size_fits_part_limit } from '@wisecom/atlas-core/services/shared/object-streaming/multipart-part-plan';
import type { StorageObjectLockPolicy, TenantContext } from '@wisecom/atlas-types';
import type { DriveDeltaItem } from '@/drive-ports';
import { size_checked_chunks } from '@/backup/download/download-integrity';
import { stream_chunks_with_url_refresh } from '@/backup/content-capture/large-file-url-refresh';
import { format_bytes } from '@/shared/format-bytes';
import type { DriveStorageKeys } from '@/shared/storage-keys';

export interface LargeFileResult {
  readonly checksum: string;
  readonly storage_key: string;
  readonly stored: boolean;
  readonly deduplicated: boolean;
}

/** Resolves the short-lived download URL for an item whose delta page did not carry one. */
export interface DriveDownloadUrlResolver {
  resolve_download_url(item: DriveDeltaItem): Promise<string | undefined>;
}

/**
 * What a provider supplies to the shared large-file pipeline: its key layout and its chunk
 * fetcher. The two providers reach for different chunked-download adapters, which is the only
 * behavioural difference between the copies this replaces.
 */
export interface DriveLargeFileDeps {
  readonly keys: DriveStorageKeys;
  /** Yields the file's chunks from `start_offset`, so a download resumes after a URL refresh. */
  readonly fetch_chunks: (
    download_url: string,
    total_bytes: number,
    item_id: string,
    abort_signal?: AbortSignal,
    start_offset?: number,
  ) => AsyncIterable<Buffer>;
}

/** How one large-file transfer is stored and cancelled. */
export interface LargeFileStreamOptions {
  /** Retention applied to the stored object, when the bucket enforces one. */
  readonly object_lock_policy?: StorageObjectLockPolicy | undefined;
  readonly abort_signal?: AbortSignal | undefined;
}

/**
 * Single-download, zero-disk pipeline for files at or above the large-file threshold. Streams
 * encrypted parts to an S3 staging key, then either aborts (dedup) or copies to the canonical
 * content-addressed key.
 *
 * The URL is resolved when the download starts, not taken from the delta listing: a large file can
 * be reached long after its listing, and a URL that expired before its first byte costs a whole
 * extra round trip per file. Mid-transfer expiry is handled by the chunk stream itself.
 */
export async function process_large_drive_file(
  deps: DriveLargeFileDeps,
  connector: DriveDownloadUrlResolver,
  item: DriveDeltaItem,
  owner_id: string,
  ctx: TenantContext,
  options: LargeFileStreamOptions = {},
): Promise<LargeFileResult> {
  const { object_lock_policy, abort_signal } = options;
  // A file too large to upload is refused before Graph is asked for anything (issue #925).
  assert_listed_size_fits_part_limit(item.size_bytes);
  const download_url = await connector.resolve_download_url(item);
  if (!download_url) {
    throw new Error(`Could not resolve download URL for large file ${item.item_id}`);
  }

  const staging_key = deps.keys.staging_key(owner_id, item.item_id);

  // Sizes only: a run log carries no file names (issue #1145).
  const size = format_bytes(item.size_bytes);
  logger.info(`Streaming a large file (${size}) via staging key...`);
  logger.debug(`Large file ${item.item_id} (${size})`);

  const result = await stream_to_content_addressed_storage(
    ctx,
    size_checked_chunks(
      stream_chunks_with_url_refresh(
        deps.fetch_chunks,
        connector,
        item,
        download_url,
        abort_signal,
      ),
      item.item_id,
      item.size_bytes,
    ),
    {
      staging_key,
      build_data_key: (content_name) => deps.keys.data_key(owner_id, content_name),
      data_scope: deps.keys.data_prefix_for(owner_id),
      listed_bytes: item.size_bytes,
      ...(object_lock_policy && { object_lock_policy }),
    },
  );

  if (result.deduplicated) {
    logger.info(`Deduplicated a large file (${size}, already stored)`);
  } else {
    logger.info(`Stored a large file (${size})`);
  }

  return result;
}

/**
 * Age past which a staging object or an incomplete upload is treated as abandoned.
 *
 * Nothing caps one item's transfer at this, and it is not meant to: a 250 GB item on a throttled
 * link can run for many hours, so the storage sweep also refuses to abort an upload with a part
 * written since the cutoff. The day is the coarse filter, recent activity is the real answer, and
 * the bucket's own `AbortIncompleteMultipartUpload` rule collects whatever both miss.
 *
 * For staging objects there is no activity to read, so the age stands alone. One is live only
 * between the multipart completion and the copy onto the canonical key, which is a server-side
 * copy of one file rather than a transfer, so a day is orders of magnitude longer than the window.
 */
const STAGING_ABANDONED_AFTER_MS = 24 * 60 * 60 * 1000;

/**
 * Removes staging objects and incomplete multipart uploads left behind by earlier runs.
 *
 * Only what is demonstrably abandoned: two backups of the same owner share one staging prefix, and
 * an unfiltered sweep deleted the object the other run was about to copy and aborted the upload it
 * was still streaming into, which failed that run with `NoSuchUpload` on its next part
 * (issue #345).
 */
export async function cleanup_stale_drive_staging(
  keys: DriveStorageKeys,
  ctx: TenantContext,
  owner_id: string,
): Promise<void> {
  const prefix = keys.staging_prefix_for(owner_id);
  const abandoned_before = new Date(Date.now() - STAGING_ABANDONED_AFTER_MS);

  const stale_keys = await ctx.storage.list_stale(prefix, abandoned_before);
  for (const key of stale_keys) {
    logger.info(`Cleaning up stale staging object: ${key}`);
    await ctx.storage.delete(key).catch(() => {});
  }

  const aborted = await ctx.storage.abort_incomplete_uploads(prefix, abandoned_before);
  if (aborted > 0) {
    logger.info(`Aborted ${aborted} incomplete staging upload(s) older than 24h`);
  }
}
