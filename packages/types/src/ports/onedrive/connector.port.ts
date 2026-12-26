import type { DriveFileSystemInfo, DriveItemIdentity } from '@/domain/drive/item-metadata';
import type { DriveSharingConnector } from '@/ports/drive/drive-sharing.port';
import type { DriveFolderColorConnector } from '@/ports/drive/folder-color.port';
import type { LargeFileContent } from '@/ports/drive/large-file-content.port';
import type { AvailabilityProbeConnector } from '@/ports/shared/availability-probe.port';
import type { DriveOwnerRef, DriveRef } from '@/ports/drive/drive-ref.port';
import type { DriveUploadOptions, DriveUploadTarget } from '@/ports/drive/upload-target.port';
export interface OneDriveDrive {
  readonly drive_id: string;
  readonly drive_name: string;
}

export type OneDriveDeltaItemKind = 'file' | 'folder';

export interface OneDriveDeltaItem {
  readonly item_id: string;
  readonly drive_id: string;
  readonly kind: OneDriveDeltaItemKind;
  readonly file_name: string;
  readonly parent_path: string;
  /** Item id of the containing folder; absent on the drive root. */
  readonly parent_id?: string;
  readonly web_url?: string;
  /** Graph package facet type (e.g. `oneNote`) when this item is a package root. */
  readonly package_type?: string | undefined;
  readonly size_bytes: number;
  readonly etag?: string;
  readonly last_modified_at?: string;
  /** Client-side timestamps from the `fileSystemInfo` facet, writable on restore. */
  readonly file_system_info?: DriveFileSystemInfo;
  readonly created_by?: DriveItemIdentity;
  readonly last_modified_by?: DriveItemIdentity;
  readonly deleted: boolean;
  /**
   * Graph reports a non-null `malware` facet for this item, so the service will
   * not serve its content. Requires `malware` in the delta `$select`.
   */
  readonly quarantined?: boolean;
  readonly download_url?: string;
  /** Graph's `root` facet: the drive root, which is never recorded as an entry. */
  readonly is_root?: boolean;
  /**
   * Graph returned a `shared` facet. Under `Prefer: hierarchicalsharing` that happens only where
   * sharing was set on the item itself, and as an empty facet where it was just removed, so it
   * marks the items whose permissions are worth reading.
   */
  readonly sharing_facet?: boolean;
}

export interface OneDriveDeltaResult {
  readonly drive_id: string;
  readonly delta_link: string;
  readonly items: OneDriveDeltaItem[];
  readonly reset_detected: boolean;
  /**
   * The delta was a fresh enumeration of the whole drive although tracking stays valid, because
   * the saved link predates the `shared` facet this version selects. Unchanged files are not downloaded
   * again, but the re-crawl tombstones still run, since a fresh listing reports no deletions.
   */
  readonly full_enumeration?: boolean;
}

export interface OneDriveFileVersion {
  readonly version_id: string;
  readonly last_modified_at: string;
  readonly size_bytes: number;
  /** Graph `driveItemVersion.lastModifiedBy`: who produced this version. */
  readonly last_modified_by?: DriveItemIdentity;
}

/**
 * Graph access for a user's OneDrive. A method that lists the owner's drives takes a
 * {@link DriveOwnerRef}, and a method that works inside one drive takes a {@link DriveRef}, the way
 * uploads take a `DriveUploadTarget`.
 */
export interface OneDriveConnector
  extends
    DriveSharingConnector,
    DriveFolderColorConnector,
    AvailabilityProbeConnector<DriveOwnerRef> {
  /** Lists all OneDrive drives for a user. */
  list_drives(owner: DriveOwnerRef): Promise<OneDriveDrive[]>;

  /** Fetches delta changes since the last sync. */
  fetch_delta(drive: DriveRef, prev_delta_link?: string): Promise<OneDriveDeltaResult>;

  /**
   * Fetches one item by id, for retrying a previously failed item that delta
   * will not re-present. Resolves undefined when Graph answers "not found"; one
   * such answer is not proof of deletion (issue #850).
   */
  fetch_item_by_id(drive: DriveRef, item_id: string): Promise<OneDriveDeltaItem | undefined>;

  /** Downloads full file content for small files; `abort_signal` ends the transfer. */
  download_file_content(item: OneDriveDeltaItem, abort_signal?: AbortSignal): Promise<Buffer>;

  /** Resolves the temporary download URL for chunked download. */
  resolve_download_url(item: OneDriveDeltaItem): Promise<string | undefined>;

  /** Lists version history for a file. */
  list_file_versions(drive_id: string, item_id: string): Promise<OneDriveFileVersion[]>;

  /**
   * Downloads a specific historical version of a file. `size_bytes` is the size Graph listed for
   * the version and scales the drain timeout.
   */
  download_file_version(
    drive_id: string,
    item_id: string,
    version_id: string,
    size_bytes?: number,
  ): Promise<Buffer>;

  /**
   * Opens a specific historical version as a stream, for versions too large to
   * hold in memory. Callers below the streaming threshold use
   * {@link download_file_version} instead.
   */
  stream_file_version(
    drive_id: string,
    item_id: string,
    version_id: string,
    size_bytes?: number,
  ): Promise<AsyncIterable<Buffer>>;

  /** Creates a folder in the user's drive. Returns the folder's item ID. */
  create_folder(drive: DriveRef, parent_id: string, folder_name: string): Promise<string>;

  /**
   * Uploads a small file (< 4MB) to OneDrive.
   *
   * `options.file_system_info` carries the timestamps the file had before it was
   * backed up. Without it the service stamps the restore time, which destroys
   * "when was this created" for every restored file.
   */
  upload_small_file(
    target: DriveUploadTarget,
    content: Buffer,
    options?: DriveUploadOptions,
  ): Promise<string | undefined>;

  /**
   * Uploads a large file via resumable upload session, buffered or streamed. Resolves the created
   * item's id when Graph returned it, which a permission restore needs.
   */
  upload_large_file(
    target: DriveUploadTarget,
    content: LargeFileContent,
    options?: DriveUploadOptions,
  ): Promise<string | undefined>;
}
