import type { DriveFileSystemInfo } from '@/domain/drive/item-metadata';
import type { DriveRef } from '@/ports/drive/drive-ref.port';

/**
 * Where an upload writes a file: the tenant, the drive of the owning segment, the parent folder
 * and the file's name.
 */
export interface DriveUploadTarget extends DriveRef {
  /** Item id of the parent folder, or `root`. */
  readonly parent_id: string;
  readonly file_name: string;
}

/** How an upload treats a name already taken, and the timestamps it stamps on the created item. */
export interface DriveUploadOptions {
  /** Graph `conflictBehavior`: `rename` when omitted, or `replace` or `fail`. */
  readonly conflict_behavior?: string | undefined;
  readonly file_system_info?: DriveFileSystemInfo | undefined;
}
