import { normalize_owner_id } from '@wisecom/atlas-core/services/shared/identifier-normalization';
import { drain_in_pages } from '@wisecom/atlas-core/services/shared/snapshot-manifests/item-pages';
import type { DriveManifestEntry } from '@/drive-ports';
import type { DrivePermissionCatalogDeps } from '@/catalog/permission-listing';
import {
  load_drive_chain_entries,
  type DriveChainManifest,
} from '@/shared/snapshot-chain/manifest-chain';

/**
 * Yields what a drive held at a snapshot, `page_size` items at a time: the newest entry of every
 * item in the snapshot's chain, without the deleted ones. The chain is read and folded before the
 * first page, so a chain that cannot be resolved rejects there, and storage is not read after it.
 *
 * @throws NotFoundError when the owning segment has no such snapshot.
 * @throws UnreadableObjectsError when a manifest the snapshot's chain needs is damaged or missing.
 */
export async function* list_drive_snapshot_items<TManifest extends DriveChainManifest>(
  deps: DrivePermissionCatalogDeps<TManifest>,
  tenant_id: string,
  owner_id: string,
  snapshot_id: string,
  page_size: number,
): AsyncGenerator<DriveManifestEntry[]> {
  yield* drain_in_pages(await live_entries(deps, tenant_id, owner_id, snapshot_id), page_size);
}

/** Resolves the live entries alone, so that nothing else keeps a page alive once it is yielded. */
async function live_entries<TManifest extends DriveChainManifest>(
  deps: DrivePermissionCatalogDeps<TManifest>,
  tenant_id: string,
  owner_id: string,
  snapshot_id: string,
): Promise<DriveManifestEntry[]> {
  const ctx = await deps.tenant_factory.create_readonly(tenant_id);
  try {
    const owner = normalize_owner_id(owner_id);
    const chain = await load_drive_chain_entries(deps.manifests, ctx, owner, snapshot_id);
    return chain.entries
      .map(({ entry }) => entry)
      .filter((entry) => entry.change_type !== 'deleted');
  } finally {
    ctx.destroy();
  }
}
