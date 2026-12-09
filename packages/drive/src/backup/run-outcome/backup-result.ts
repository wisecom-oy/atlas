import type { NoSnapshotReason } from '@wisecom/atlas-types';
import type { DriveOwnerSegment } from '@/backup/snapshot-build/owner-segment';

/**
 * The counts and verdict every drive backup result reports, whether or not it wrote a snapshot,
 * apart from how many drives or libraries it scanned.
 */
export interface DriveRunCounts {
  readonly files_stored: number;
  readonly files_deduplicated: number;
  readonly deleted_items: number;
  readonly versions_stored: number;
  readonly versions_unavailable: number;
  readonly errors: string[];
  readonly warnings: string[];
  readonly interrupted: boolean;
  readonly healthy: boolean;
}

/**
 * Whom a result reports on and what it scanned: the owning segment, and the scanned count under
 * the provider's name for it, `{ drives_scanned }` on OneDrive and `{ libraries_scanned }` on
 * SharePoint. The count is the first summary field in both.
 */
export interface DriveResultSubject<TOwner extends object, TScanned extends object> {
  readonly owner: DriveOwnerSegment<TOwner>;
  readonly scanned: TScanned;
}

/** The summary fields every drive backup result carries after its scanned count. */
export interface DriveBackupSummaryBody {
  readonly files_changed: number;
  readonly files_stored: number;
  readonly files_deduplicated: number;
  readonly deleted_items: number;
  readonly cursor_updated: boolean;
  readonly snapshot_created: boolean;
  readonly no_snapshot_reason?: NoSnapshotReason | undefined;
  readonly versions_stored: number;
  readonly versions_unavailable: number;
  readonly errors: string[];
  readonly warnings: string[];
  readonly healthy: boolean;
}

/** A drive backup result, typed by the provider's owner field, scanned count and manifest. */
export type DriveBackupResult<TOwner, TScanned, TSnapshot> = TOwner & {
  readonly snapshot: TSnapshot;
  readonly interrupted: boolean;
  readonly summary: TScanned & DriveBackupSummaryBody;
};

/** How the run ended as far as its summary says: what it changed and what it saved. */
interface SummaryOutcome {
  readonly files_changed: number;
  readonly cursor_updated: boolean;
  readonly snapshot_created: boolean;
  readonly no_snapshot_reason?: NoSnapshotReason | undefined;
}

/** The counts of a run that scanned nothing, carrying the verdict it reports. */
export function unscanned_drive_run_counts(
  verdict: Pick<DriveRunCounts, 'errors' | 'warnings' | 'interrupted' | 'healthy'>,
): DriveRunCounts {
  return {
    files_stored: 0,
    files_deduplicated: 0,
    deleted_items: 0,
    versions_stored: 0,
    versions_unavailable: 0,
    ...verdict,
  };
}

/** Lays out the summary in reported key order, with the no-snapshot reason only when given. */
function build_summary<TScanned extends object>(
  scanned: TScanned,
  counts: DriveRunCounts,
  outcome: SummaryOutcome,
): TScanned & DriveBackupSummaryBody {
  const { files_stored, files_deduplicated, deleted_items, versions_stored } = counts;
  const { versions_unavailable, errors, warnings, healthy } = counts;
  const { files_changed, cursor_updated, snapshot_created, no_snapshot_reason } = outcome;
  return {
    ...scanned,
    files_changed,
    files_stored,
    files_deduplicated,
    deleted_items,
    cursor_updated,
    snapshot_created,
    ...(no_snapshot_reason !== undefined && { no_snapshot_reason }),
    versions_stored,
    versions_unavailable,
    errors,
    warnings,
    healthy,
  };
}

/** Builds the result of a run that created and persisted a snapshot. */
export function build_drive_success_result<
  TOwner extends object,
  TScanned extends object,
  TSnapshot extends { readonly entries: readonly unknown[] },
>(
  subject: DriveResultSubject<TOwner, TScanned>,
  snapshot: TSnapshot,
  counts: DriveRunCounts,
): DriveBackupResult<TOwner, TScanned, TSnapshot> {
  return {
    ...subject.owner.field,
    snapshot,
    interrupted: counts.interrupted,
    summary: build_summary(subject.scanned, counts, {
      files_changed: snapshot.entries.length,
      cursor_updated: true,
      snapshot_created: true,
    }),
  };
}

/**
 * Builds the result of a run that created no snapshot. `cursor_updated` says whether the run saved
 * its delta cursor: a run cancelled before its scan finished writes none (issue #693).
 */
export function build_drive_empty_result<TOwner extends object, TScanned extends object>(
  subject: DriveResultSubject<TOwner, TScanned>,
  counts: DriveRunCounts,
  cursor_updated: boolean,
  no_snapshot_reason?: NoSnapshotReason,
): DriveBackupResult<TOwner, TScanned, undefined> {
  return {
    ...subject.owner.field,
    snapshot: undefined,
    interrupted: counts.interrupted,
    summary: build_summary(subject.scanned, counts, {
      files_changed: 0,
      cursor_updated,
      snapshot_created: false,
      no_snapshot_reason,
    }),
  };
}
