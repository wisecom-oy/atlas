import { inject, injectable } from 'inversify';
import type {
  SharePointFileVersionIndexRepository,
  SharePointManifestRepository,
  OwnerLeasePort,
  SnapshotPruneOptions,
  SnapshotPruneResult,
  SnapshotPruneUseCase,
  TenantContextFactory,
} from '@wisecom/atlas-types';
import {
  SHAREPOINT_FILE_VERSION_INDEX_REPOSITORY_TOKEN,
  SHAREPOINT_MANIFEST_REPOSITORY_TOKEN,
  OWNER_LEASE_TOKEN,
  TENANT_CONTEXT_FACTORY_TOKEN,
} from '@wisecom/atlas-types';
import { run_owner_deletion } from '@wisecom/atlas-core/services/deletion/shared/leased-owner-deletion';
import { prune_owner_snapshots } from '@wisecom/atlas-core/services/retention/snapshot-prune-run';
import { normalize_owner_id } from '@wisecom/atlas-core/services/shared/identifier-normalization';
import { sharepoint_prune_target } from '@/services/retention/prune-target';

/** Removes a SharePoint site's snapshots older than a cut-off and keeps the newer ones restorable. */
@injectable()
export class SharePointSnapshotPruneService implements SnapshotPruneUseCase {
  constructor(
    @inject(TENANT_CONTEXT_FACTORY_TOKEN) private readonly _tenant_factory: TenantContextFactory,
    @inject(SHAREPOINT_MANIFEST_REPOSITORY_TOKEN)
    private readonly _manifests: SharePointManifestRepository,
    @inject(SHAREPOINT_FILE_VERSION_INDEX_REPOSITORY_TOKEN)
    private readonly _indexes: SharePointFileVersionIndexRepository,
    @inject(OWNER_LEASE_TOKEN) private readonly _leases: OwnerLeasePort,
  ) {}

  /**
   * Prunes one site under its lease, as a snapshot delete does, so it is refused with
   * `OwnerBusyError` while another operation holds it. See `prune_owner_snapshots`.
   */
  async prune_snapshots(
    tenant_id: string,
    site_id: string,
    options: SnapshotPruneOptions,
  ): Promise<SnapshotPruneResult> {
    site_id = normalize_owner_id(site_id);
    return run_owner_deletion(
      { tenant_factory: this._tenant_factory, leases: this._leases },
      tenant_id,
      { workload: 'sharepoint', owner_id: site_id },
      (ctx, lease) =>
        prune_owner_snapshots(
          sharepoint_prune_target(ctx, this._manifests, this._indexes, site_id),
          lease,
          options,
        ),
    );
  }
}
