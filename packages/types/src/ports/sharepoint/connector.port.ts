import type { DriveFileSystemInfo, DriveItemIdentity } from '@/domain/drive/item-metadata';
import type { DriveSharingConnector } from '@/ports/drive/drive-sharing.port';
import type { DriveFolderColorConnector } from '@/ports/drive/folder-color.port';
import type { LargeFileContent } from '@/ports/drive/large-file-content.port';
import type { AvailabilityProbeConnector } from '@/ports/shared/availability-probe.port';
import type { DriveOwnerRef, DriveRef } from '@/ports/drive/drive-ref.port';
import type { DriveUploadOptions, DriveUploadTarget } from '@/ports/drive/upload-target.port';
/**
 * What a listed site is. `file_storage_container` is a SharePoint Embedded container (web URL under
 * `/contentstorage/`): Graph refuses it to an app that holds only `Sites` permissions, because it
 * needs `FileStorageContainer.Selected`, so Atlas cannot back it up (issue #772).
 */
export type SharePointSiteKind = 'site' | 'file_storage_container';

export interface SharePointSite {
  readonly site_id: string;
  readonly site_url: string;
  readonly display_name: string;
  readonly kind: SharePointSiteKind;
}

/**
 * Result of walking a site's subsite tree. A listing that failed after retries
 * is reported in `errors`, naming the parent site, so an empty list and an
 * inaccessible subtree are never indistinguishable. `warnings` carries the
 * coverage notes that are not failures, such as the depth ceiling.
 */
export interface SharePointSubsiteTree {
  readonly sites: SharePointSite[];
  readonly warnings: string[];
  readonly errors: string[];
}

export interface SharePointDocumentLibrary {
  readonly drive_id: string;
  readonly drive_name: string;
}

export type SharePointDeltaItemKind = 'file' | 'folder';

export interface SharePointDeltaItem {
  readonly item_id: string;
  readonly drive_id: string;
  readonly kind: SharePointDeltaItemKind;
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

export interface SharePointDeltaResult {
  readonly drive_id: string;
  readonly delta_link: string;
  readonly items: SharePointDeltaItem[];
  readonly reset_detected: boolean;
  /**
   * The delta was a fresh enumeration of the whole drive although tracking stays valid, because
   * the saved link predates the `shared` facet this version selects. Unchanged files are not downloaded
   * again, but the re-crawl tombstones still run, since a fresh listing reports no deletions.
   */
  readonly full_enumeration?: boolean;
}

export interface SharePointFileVersion {
  readonly version_id: string;
  readonly last_modified_at: string;
  readonly size_bytes: number;
  /** Graph `driveItemVersion.lastModifiedBy`: who produced this version. */
  readonly last_modified_by?: DriveItemIdentity;
}

/** A site to resolve: the tenant, and the site's URL path or ID as the operator gave it. */
export interface SharePointSiteLookup {
  readonly tenant_id: string;
  readonly site_url_or_id: string;
}

/**
 * Graph access for SharePoint sites and their document libraries. A method that lists a site's
 * libraries or subsites takes the site as a {@link DriveOwnerRef}, whose `owner_id` is the site ID,
 * and a method that works inside one library takes a {@link DriveRef}, the way uploads take a
 * `DriveUploadTarget`.
 */
export interface SharePointSiteConnector
  extends
    DriveSharingConnector,
    DriveFolderColorConnector,
    AvailabilityProbeConnector<DriveOwnerRef> {
  /** Lists all SharePoint sites in the tenant. */
  list_sites(tenant_id: string): Promise<SharePointSite[]>;

  /** Resolves a single site by URL path or site ID. */
  resolve_site(lookup: SharePointSiteLookup): Promise<SharePointSite>;

  /** Recursively lists every subsite beneath a site (`GET /sites/{id}/sites`). */
  list_subsites(site: DriveOwnerRef): Promise<SharePointSubsiteTree>;

  /** Lists document libraries (drives) within a site. */
  list_document_libraries(site: DriveOwnerRef): Promise<SharePointDocumentLibrary[]>;

  /**
   * Whether a library still exists, read by its drive id. Graph leaves some libraries out of a
   * site's listing, so a library missing there may still exist. Resolves false only when Graph
   * answers that there is no such item, and rejects when the answer decides nothing.
   */
  document_library_exists(library: DriveRef): Promise<boolean>;

  /** Fetches delta changes since the last sync for a document library. */
  fetch_delta(drive: DriveRef, prev_delta_link?: string): Promise<SharePointDeltaResult>;

  /**
   * Fetches one item by id, for retrying a previously failed item that delta
   * will not re-present. Resolves undefined when Graph answers "not found"; one
   * such answer is not proof of deletion (issue #850).
   */
  fetch_item_by_id(drive: DriveRef, item_id: string): Promise<SharePointDeltaItem | undefined>;

  /** Downloads full file content for small/medium files; `abort_signal` ends the transfer. */
  download_file_content(item: SharePointDeltaItem, abort_signal?: AbortSignal): Promise<Buffer>;

  /** Resolves the temporary download URL for chunked download. */
  resolve_download_url(item: SharePointDeltaItem): Promise<string | undefined>;

  /** Lists version history for a file. */
  list_file_versions(drive_id: string, item_id: string): Promise<SharePointFileVersion[]>;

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

  /** Creates a folder in a document library. Returns the folder's item ID. */
  create_folder(drive: DriveRef, parent_id: string, folder_name: string): Promise<string>;

  /** Uploads a small file (< 4 MiB) to a document library. */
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
