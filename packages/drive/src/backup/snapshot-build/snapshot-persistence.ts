import type { HeldOwnerLease, TenantContext } from '@wisecom/atlas-types';
import type { DriveFileVersionRecord, DriveManifestEntry } from '@/drive-ports';
import type { DriveOwnerSegment } from '@/backup/snapshot-build/owner-segment';
import {
  build_drive_run_version_indexes,
  type DriveRunVersionIndex,
} from '@/backup/snapshot-build/run-version-indexes';

/**
 * The repositories and lease a run commits its snapshot through. Each provider's manifest, version
 * index and cursor repository satisfies these shapes with its own stored types.
 */
export interface DriveSnapshotStores<TManifest, TOwner extends object, TCursor> {
  readonly manifests: {
    save(ctx: TenantContext, manifest: TManifest, lease: HeldOwnerLease): Promise<void>;
  };
  readonly file_indexes: {
    write_run_index(
      ctx: TenantContext,
      owner_id: string,
      snapshot_id: string,
      indexes: DriveRunVersionIndex<TOwner>[],
    ): Promise<void>;
  };
  readonly cursors: { save(ctx: TenantContext, cursor: TCursor): Promise<void> };
  readonly lease: HeldOwnerLease;
}

/** What a run that created a snapshot commits: the manifest, its entries, cursor and version rows. */
export interface DriveSnapshotCommit<TManifest, TCursor> {
  readonly snapshot: TManifest;
  readonly entries: readonly DriveManifestEntry[];
  readonly cursor: TCursor;
  readonly collected_rows: ReadonlyMap<string, readonly DriveFileVersionRecord[]>;
}

/**
 * Saves the snapshot manifest, the run's version index and the delta cursor. Each write is
 * preceded by a lease check, so a run that lost its owner commits nothing (issue #623).
 */
export async function persist_drive_snapshot_backup<
  TManifest extends { readonly snapshot_id: string },
  TOwner extends object,
  TCursor,
>(
  run: { readonly ctx: TenantContext; readonly owner: DriveOwnerSegment<TOwner> },
  stores: DriveSnapshotStores<TManifest, TOwner, TCursor>,
  commit: DriveSnapshotCommit<TManifest, TCursor>,
): Promise<void> {
  const { ctx, owner } = run;
  const { manifests, file_indexes, cursors, lease } = stores;
  const { snapshot, entries, cursor, collected_rows } = commit;
  const { snapshot_id } = snapshot;
  lease.assert_held();
  await manifests.save(ctx, snapshot, lease);
  await file_indexes.write_run_index(
    ctx,
    owner.id,
    snapshot_id,
    build_drive_run_version_indexes(owner, snapshot_id, entries, collected_rows),
  );
  lease.assert_held();
  await cursors.save(ctx, cursor);
}
