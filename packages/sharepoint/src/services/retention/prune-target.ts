import type {
  SharePointFileVersionIndexRepository,
  SharePointManifestRepository,
  SharePointSnapshotManifest,
  TenantContext,
} from '@wisecom/atlas-types';
import type { SnapshotPruneTarget } from '@wisecom/atlas-core/services/retention/snapshot-prune-target';
import { drive_prune_target } from '@wisecom/atlas-drive/retention/drive-prune-target';
import { SHAREPOINT_KEYS } from '@/services/shared/storage-keys';

/** One SharePoint site as the prune sees it, by its normalized id. */
export function sharepoint_prune_target(
  ctx: TenantContext,
  manifests: SharePointManifestRepository,
  indexes: SharePointFileVersionIndexRepository,
  site_id: string,
): SnapshotPruneTarget<SharePointSnapshotManifest> {
  return drive_prune_target({
    label: 'SharePoint',
    ctx,
    keys: SHAREPOINT_KEYS,
    owner_id: site_id,
    list_summaries: () => manifests.list_snapshot_summaries(ctx, site_id),
    read_manifest: (key) => manifests.read_manifest_at(ctx, key),
    replace_with_baseline: (manifest, lease) =>
      manifests.replace_with_baseline(ctx, manifest, lease),
    forget_rows: (snapshot_ids, lease) =>
      manifests.forget_snapshot_summaries(ctx, site_id, snapshot_ids, lease),
    list_indexes: () => indexes.list_readable_by_site(ctx, site_id),
    read_index_object: (key) => indexes.read_index_object_at(ctx, key),
    replace_run_index: (snapshot_id, rows) =>
      indexes.replace_run_index(
        ctx,
        site_id,
        snapshot_id,
        rows.map((index) => ({ ...index, site_id, versions: [...index.versions] })),
      ),
  });
}
