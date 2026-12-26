import type { SnapshotChainLink } from '@/domain/shared/snapshot-chain';
import type {
  DriveFileSystemInfo,
  DriveFolderColor,
  DriveItemIdentity,
} from '@/domain/drive/item-metadata';
import type { DriveFolderRecord } from '@/domain/drive/folder-record';
import type { DriveEntryKind, DrivePermission } from '@/domain/drive/permission';
import type { FailedItemLedger } from '@/domain/shared/failed-item';
import type { PendingVersionCapture } from '@/domain/shared/pending-version-capture';
import type { ManifestObjectLockPolicy } from '@/domain/outlook/manifest';

/**
 * `permissions_changed` records a sharing change on an item whose content did not change: the
 * entry carries the earlier blob reference and the new permissions.
 */
export type OneDriveChangeType =
  | 'created'
  | 'updated'
  | 'moved'
  | 'renamed'
  | 'moved_and_renamed'
  | 'deleted'
  | 'permissions_changed';

export interface OneDriveSnapshotManifest extends SnapshotChainLink {
  readonly id: string;
  readonly tenant_id: string;
  readonly owner_id: string;
  readonly owner_email?: string;
  readonly owner_display_name?: string;
  readonly snapshot_id: string;
  readonly created_at: Date;
  readonly total_files: number;
  readonly total_size_bytes: number;
  /**
   * The Object Lock retention the run stamped on the objects it wrote: the mode and days it
   * requested, and the mode and retain-until instant it applied. Absent when the run requested no
   * retention, and on manifests written before 7.3.0, where it means "not recorded" (#975).
   */
  readonly object_lock?: ManifestObjectLockPolicy | undefined;
  readonly entries: OneDriveManifestEntry[];
}

export interface OneDriveManifestEntry {
  readonly file_id: string;
  readonly drive_id: string;
  readonly file_name: string;
  readonly parent_path: string;
  readonly web_url?: string;
  readonly size_bytes: number;
  readonly storage_key?: string;
  readonly checksum?: string;
  readonly etag?: string;
  readonly last_modified_at?: string;
  /** Client-side timestamps, writable on restore unlike the service-side ones. */
  readonly file_system_info?: DriveFileSystemInfo;
  /** Graph `createdBy`; captured for audit. Restoring authorship needs migration-grade APIs. */
  readonly created_by?: DriveItemIdentity;
  /** Graph `lastModifiedBy`; captured for audit. */
  readonly last_modified_by?: DriveItemIdentity;
  readonly backup_at: string;
  readonly change_type: OneDriveChangeType;
  /**
   * What the entry records. Absent means a file, which is every entry written before folder
   * metadata was captured, so older snapshots read exactly as before.
   */
  readonly kind?: Exclude<DriveEntryKind, 'file'> | undefined;
  /** The item's non-inherited permissions at backup time. Absent means none were captured. */
  readonly permissions?: readonly DrivePermission[] | undefined;
  /** A folder's colour at backup time. Absent means none was set, or the entry predates capture. */
  readonly folder_color?: DriveFolderColor | undefined;
}

export interface OneDriveFileVersionRecord {
  readonly snapshot_id: string;
  readonly backup_at: string;
  readonly drive_id: string;
  readonly file_name: string;
  readonly parent_path: string;
  /** Microsoft Graph `DriveItemVersion.id` when this row is a historical version. */
  readonly version_id?: string;
  readonly web_url?: string;
  readonly size_bytes: number;
  readonly storage_key?: string;
  readonly checksum?: string;
  readonly etag?: string;
  readonly last_modified_at?: string;
  /** Graph `driveItemVersion.lastModifiedBy`: who produced this version. */
  readonly last_modified_by?: DriveItemIdentity;
  readonly change_type: OneDriveChangeType;
}

export interface OneDriveFileVersionIndex {
  readonly file_id: string;
  readonly owner_id: string;
  readonly versions: OneDriveFileVersionRecord[];
}

/** Exact position in one file's historical-version stream. */
export interface OneDriveVersionWatermark {
  readonly last_modified_at: string;
  /** Version ids captured at this timestamp; Graph timestamps have only second precision. */
  readonly version_ids: string[];
}

export interface OneDriveDeltaCursor {
  readonly owner_id: string;
  readonly delta_link_by_drive: Record<string, string>;
  readonly previous_path_by_file_id: Record<string, string>;
  readonly previous_name_by_file_id: Record<string, string>;
  /**
   * The eTag of each file's newest entry. Empty for an item whose newest entry is a tombstone, which
   * then has no path or name either, so it is recorded as new if it returns (issue #1162).
   */
  readonly previous_etag_by_file_id: Record<string, string>;
  readonly previous_kind_by_file_id: Record<string, DriveEntryKind>;
  /**
   * Digest of each item's captured non-inherited permissions, for items that had any or that
   * carry a manifest entry because of them (folders). A re-presented item whose digest is
   * unchanged writes no entry. Absent on cursors written before permissions were captured.
   */
  readonly permission_digest_by_item_id?: Record<string, string> | undefined;
  /**
   * The colour recorded on each coloured folder's newest entry. A folder delta re-presents with
   * the same colour writes no entry. Absent on cursors written before folder colours were captured.
   */
  readonly folder_color_by_item_id?: Record<string, DriveFolderColor> | undefined;
  /**
   * Every folder of each drive read since the index existed, so that a renamed or moved folder
   * re-paths the files below it, which delta does not return. A drive is indexed when its root has
   * a record here. Absent on cursors written before folders were indexed; their drives are listed
   * in full once.
   */
  readonly folder_by_item_id?: Record<string, DriveFolderRecord> | undefined;
  /**
   * Exact historical-version position per file. The timestamp skips older
   * versions; `version_ids` distinguishes versions that share Graph's
   * second-precision timestamp. Legacy string values are upgraded on the next
   * change to that file. Absent on older cursors; the next run seeds it once
   * from the index.
   */
  readonly version_watermark_by_file_id?: Record<string, OneDriveVersionWatermark | string>;
  /**
   * Files whose version capture has not finished, keyed by file id. A run that finds the content
   * already stored still captures these files' versions (issue #858). Absent on older cursors.
   */
  readonly pending_versions_by_file_id?: Record<string, PendingVersionCapture>;
  /**
   * The eTag each file had when a run last read all its earlier versions, also when it had none. A
   * file whose content is already stored has its versions read again when this differs from its
   * current eTag (issue #1158). Absent on cursors written before this was recorded.
   */
  readonly versions_read_etag_by_file_id?: Record<string, string> | undefined;
  /**
   * Items that failed to back up, kept so a later run can retry them: delta
   * will not re-present an unchanged item once the link has advanced past it.
   */
  readonly failed_items?: FailedItemLedger | undefined;
  /**
   * Folder scope this cursor's delta links were advanced under, normalised, or
   * absent for a whole-drive backup.
   *
   * A delta link records how far the *drive* was consumed, not how far the
   * scope was, so reusing a link across different scopes would skip changes
   * that were filtered out under the previous one. A run whose scope differs
   * from this value therefore re-crawls instead of resuming.
   */
  readonly folder_scope?: string | undefined;
  readonly updated_at: string;
  /**
   * The owner's newest snapshot when the cursor was saved, or `null` when the owner had none. The
   * cursor is resumed only while that snapshot's manifest still exists (issue #725). Absent on
   * cursors written before 7.0.
   */
  readonly snapshot_id?: string | null;
}
