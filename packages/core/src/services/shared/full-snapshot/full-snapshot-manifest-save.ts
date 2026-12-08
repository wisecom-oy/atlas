import type { HeldOwnerLease, SnapshotSummary, TenantContext } from '@wisecom/atlas-types';
import {
  save_full_snapshot_manifest,
  type FullSnapshotManifest,
  type FullSnapshotManifestLayout,
} from '@/services/shared/full-snapshot/full-snapshot-manifest-store';
import { normalize_owner_id } from '@/services/shared/identifier-normalization';
import type { SnapshotSummaryLayout } from '@/services/shared/snapshot-summary/snapshot-summary-layout';
import { record_snapshot_summary_or_warn } from '@/services/shared/snapshot-summary/snapshot-summary-writer';

/**
 * Stores one full snapshot manifest (create-only, checked as its reader checks it, and read back),
 * then records its row in the mailbox's summary index. `lease` is checked right before that write.
 */
export async function save_full_snapshot_with_summary<
  M extends FullSnapshotManifest,
  S extends SnapshotSummary,
>(
  ctx: TenantContext,
  layout: FullSnapshotManifestLayout,
  summary_layout: SnapshotSummaryLayout<M, S>,
  summarize: (manifest: M, storage_key: string) => S,
  manifest: M,
  lease?: HeldOwnerLease,
): Promise<void> {
  await save_full_snapshot_manifest(ctx, layout, manifest);
  const owner_id = normalize_owner_id(manifest.mailbox_id);
  const key = layout.manifest_key(owner_id, manifest.snapshot_id);
  await record_snapshot_summary_or_warn(
    ctx,
    summary_layout,
    owner_id,
    summarize(manifest, key),
    lease,
  );
}
