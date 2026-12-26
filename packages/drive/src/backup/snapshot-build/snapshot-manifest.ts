import type { ManifestObjectLockPolicy, SnapshotChainLink } from '@wisecom/atlas-types';
import type { DriveManifestEntry } from '@/drive-ports';
import type { DriveOwnerSegment } from '@/backup/snapshot-build/owner-segment';
import { count_file_entries } from '@/shared/manifest-entries/entry-kind';

/** The manifest fields a run takes from its clock, retention and chain rather than from its scan. */
export interface DriveSnapshotStamp extends SnapshotChainLink {
  readonly created_at: Date;
  readonly object_lock?: ManifestObjectLockPolicy | undefined;
}

/** The manifest fields every drive provider writes, around its owning segment and labels. */
export interface DriveSnapshotManifestBody<TEntry> extends SnapshotChainLink {
  readonly id: string;
  readonly tenant_id: string;
  readonly snapshot_id: string;
  readonly created_at: Date;
  readonly total_files: number;
  readonly total_size_bytes: number;
  readonly object_lock?: ManifestObjectLockPolicy | undefined;
  readonly entries: TEntry[];
}

/**
 * Builds the snapshot manifest a run writes for its entries. The owning segment's field and its
 * `labels` (`owner_email` and `owner_display_name`, or `site_url` and `site_display_name`) follow
 * `tenant_id`, which is where both providers have always written them.
 */
export function build_drive_snapshot_manifest<
  TEntry extends Pick<DriveManifestEntry, 'kind' | 'size_bytes'>,
  TOwner extends object,
  TLabels extends object,
>(
  run: { readonly tenant_id: string; readonly snapshot_id: string },
  owner: DriveOwnerSegment<TOwner>,
  labels: TLabels,
  entries: TEntry[],
  stamp: DriveSnapshotStamp,
): DriveSnapshotManifestBody<TEntry> & TOwner & TLabels {
  const { tenant_id, snapshot_id } = run;
  const { created_at, object_lock, builds_on, captured_scopes } = stamp;
  return {
    id: `${owner.id}-${snapshot_id}`,
    tenant_id,
    ...owner.field,
    ...labels,
    snapshot_id,
    created_at,
    total_files: count_file_entries(entries),
    total_size_bytes: entries.reduce((sum, entry) => sum + entry.size_bytes, 0),
    ...(object_lock !== undefined && { object_lock }),
    ...(builds_on !== undefined && { builds_on }),
    ...(captured_scopes !== undefined && { captured_scopes }),
    entries,
  };
}
