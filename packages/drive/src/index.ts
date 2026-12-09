/**
 * The drive behaviour OneDrive and SharePoint share, taking each provider's values as arguments.
 *
 * The modules that still exist twice in the provider packages fall into two groups (#306). The
 * ones with real differences carry a comment saying so and what the difference is:
 * `backup.service.ts`, `restore.service.ts` and `restore-folder-path.ts`.
 * Everything else that still pairs up by name is a binder: a class that satisfies a per-provider
 * port, a descriptor that names the manifest lookup, or a module that supplies the key layout and
 * a chunk fetcher to the shared code below. Those exist precisely to
 * hold the provider's values, so deduplicating them would mean giving up the separate ports, and
 * a near-zero diff there is the intended result rather than duplication left behind.
 *
 * Binders measured in #1041, each a near-zero diff for that reason:
 * - `prune.service.ts` maps its port's methods (`list_readable_by_owner` or `_by_site`) onto
 *   `drive_prune_target` and injects its provider's repository tokens.
 * - `large-file-pipeline.ts` names its key layout and chunk downloader for `process_large_drive_file`.
 * - `s3-*-manifest-repository.adapter.ts` implements its port's method names over the shared
 *   manifest store, with its own summary fields (`owner_email` or `site_url`).
 * - `s3-*-file-version-index-repository.adapter.ts` keeps its port's method names and the stored
 *   payload's `owner_id` or `site_id` field; the watermark rebuild is shared.
 * - `graph-*-restore.adapter.ts` builds its Graph drive path for `graph-drive-restore`.
 * - `backup-builders.ts` binds its owning segment, manifest labels, scanned-count name and entry
 *   placement to `backup/snapshot-build` and `backup/run-outcome/backup-result` (#1070). Only
 *   OneDrive adds `folder_scope` to its cursor. Both render their OneNote package warnings through
 *   `build_package_warnings` in `backup/run-outcome/package-item-reporter`.
 */
export * from '@/drive-ports';
export {
  download_with_retry,
  type DownloadRetryOptions,
} from '@/backup/content-capture/download-retry';
export { classify_drive_change } from '@/backup/delta-scan/change-classifier';
export { resolve_backed_up_kind } from '@/backup/delta-scan/backed-up-item-kind';
export {
  peek_drive_statuses,
  summarize_drive_statuses,
  type DriveStatusPeekInput,
  type DriveStatusSummary,
  type DriveStatusTarget,
} from '@/status/drive-status-peek';
export {
  classify_empty_run,
  type EmptyRunEvidence,
} from '@/backup/run-outcome/empty-run-classifier';
export {
  process_drive_backup_file,
  type FileProcessResult,
} from '@/backup/content-capture/file-processor';
export {
  process_large_drive_file,
  cleanup_stale_drive_staging,
  type DriveDownloadUrlResolver,
  type DriveLargeFileDeps,
  type LargeFileResult,
} from '@/backup/content-capture/large-file-pipeline';
export { format_bytes } from '@/shared/format-bytes';
export { LARGE_FILE_THRESHOLD } from '@/backup/content-capture/large-file-threshold';
export {
  assert_range_chunk,
  assert_transferred_size,
  DownloadIntegrityError,
} from '@/backup/download/download-integrity';
export {
  create_cdn_chunk_downloader,
  CHUNK_DOWNLOAD_THRESHOLD,
  type CdnChunkDownloader,
} from '@/backup/download/cdn-chunk-download';
export { CHUNK_SIZE_BYTES, compute_chunk_timeout_ms } from '@/backup/download/cdn-chunk-request';
export { CdnHttpError, ChunkDownloadError } from '@/backup/download/cdn-chunk-errors';
export {
  stream_whole_file_in_chunks,
  type WholeFileStreamOptions,
} from '@/backup/download/whole-file-stream';
export { should_stream_restore, verify_streaming_checksum } from '@/restore/streaming-restore';
export { filter_drive_entries } from '@/shared/manifest-entries/entry-filter';
export { join_drive_path } from '@/shared/manifest-entries/logical-path';
export {
  load_drive_chain_entries,
  restorable_entries,
  type DriveChainEntryRow,
  type DriveManifestLookup,
} from '@/shared/snapshot-chain/manifest-chain';
export {
  build_drive_storage_keys,
  type DriveStorageKeys,
  type InvalidSegmentHint,
} from '@/shared/storage-keys';
export { save_drive_snapshot, type DriveSaveDeps } from '@/save/save-snapshot';
export {
  verify_drive_snapshot,
  type DriveVerificationResult,
  type DriveVerifyDeps,
} from '@/verification/verify-snapshot';
export {
  list_drive_snapshots,
  list_drive_file_versions,
  type DriveCatalogDeps,
} from '@/catalog/catalog-queries';
export { ensure_drive_folder_path, type DriveFolderCreator } from '@/restore/folder-path';
export { upload_content_to_session, LARGE_UPLOAD_CHUNK } from '@/restore/upload-session';
export {
  restore_drive_version,
  type DriveUploadConnector,
  type DriveVersionRestoreDeps,
} from '@/restore/version-restore';
export {
  sync_file_versions,
  type VersionSyncOutcome,
  type VersionSyncResult,
} from '@/versioning/version-sync';
export { collect_run_versions, type RunVersionCollector } from '@/versioning/run-version-collector';
export {
  store_version_content,
  VersionDownloadError,
  type StoredVersionContent,
} from '@/versioning/version-content-store';
export { split_parent_path, build_restored_file_name } from '@/versioning/version-placement';
export { resolve_file_id, version_logical_path } from '@/versioning/version-reference';
export {
  select_versions_to_restore,
  type SelectedVersion,
  type VersionSelection,
} from '@/versioning/version-selection';
export {
  version_timestamp_ms,
  is_version_already_captured,
  later_watermark,
  by_version_age,
} from '@/versioning/version-watermark';
