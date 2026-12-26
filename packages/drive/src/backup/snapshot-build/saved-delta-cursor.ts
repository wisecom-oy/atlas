import type {
  DriveEntryKind,
  DriveFolderColor,
  DriveFolderRecord,
  FailedItemLedger,
  PendingVersionCapture,
} from '@wisecom/atlas-types';
import type { DriveVersionWatermark } from '@/drive-ports';
import type { DriveOwnerSegment } from '@/backup/snapshot-build/owner-segment';
import type { RunVersionCollector } from '@/versioning/run-version-collector';

/**
 * The change-tracking maps a cursor carries from one run to the next. The metadata and
 * folder maps are optional here because SharePoint's tracking type declares them so; a provider
 * that guarantees them takes `Required<DriveCursorTracking>`, which leaves no way to pass one as
 * undefined.
 */
export interface DriveCursorTracking {
  readonly previous_path_by_file_id: Record<string, string>;
  readonly previous_name_by_file_id: Record<string, string>;
  readonly previous_etag_by_file_id: Record<string, string>;
  readonly previous_kind_by_file_id: Record<string, DriveEntryKind>;
  readonly permission_digest_by_item_id?: Record<string, string>;
  readonly folder_color_by_item_id?: Record<string, DriveFolderColor>;
  readonly folder_by_item_id?: Record<string, DriveFolderRecord>;
}

/** What the run advanced that its cursor records: the delta links and the version bookkeeping. */
export interface DriveCursorProgress {
  readonly delta_link_by_drive: Record<string, string>;
  readonly versions: Pick<RunVersionCollector, 'watermarks' | 'pending' | 'read_etags'>;
}

/**
 * What a provider adds to its cursor: the owning segment, written first, and the scope its delta
 * links were advanced under, written just before `updated_at`. The scope is `{ folder_scope }` for
 * a OneDrive run limited to a folder and `{}` otherwise; SharePoint always passes `{}`.
 */
export interface DriveCursorOwnership<TOwner extends object, TScope extends object> {
  readonly owner: DriveOwnerSegment<TOwner>;
  readonly scope: TScope;
}

/** The cursor fields every drive provider writes, besides tracking, owner and scope. */
export interface DriveSavedCursorBody {
  readonly delta_link_by_drive: Record<string, string>;
  readonly version_watermark_by_file_id: Record<string, DriveVersionWatermark | string>;
  readonly pending_versions_by_file_id: Record<string, PendingVersionCapture>;
  readonly versions_read_etag_by_file_id?: Record<string, string>;
  readonly failed_items: FailedItemLedger;
  readonly updated_at: string;
  readonly snapshot_id: string | null;
}

/**
 * Builds the delta cursor a run saves. `snapshot_id` is the snapshot the run wrote or left as the
 * newest, or `null` when the owner has none: the next run resumes the cursor only while that
 * snapshot's manifest still exists (issue #725). The tracking maps are copied in the order the run
 * holds them.
 */
export function build_drive_delta_cursor<TOwner extends object, TScope extends object>(
  ownership: DriveCursorOwnership<TOwner, TScope>,
  run: DriveCursorProgress,
  tracking: DriveCursorTracking,
  failed_items: FailedItemLedger,
  snapshot_id: string | null,
): TOwner & DriveCursorTracking & DriveSavedCursorBody & TScope {
  const { delta_link_by_drive, versions } = run;
  return {
    ...ownership.owner.field,
    delta_link_by_drive,
    ...tracking,
    version_watermark_by_file_id: versions.watermarks,
    pending_versions_by_file_id: versions.pending,
    ...(versions.read_etags && { versions_read_etag_by_file_id: versions.read_etags }),
    failed_items,
    ...ownership.scope,
    updated_at: new Date().toISOString(),
    snapshot_id,
  };
}
