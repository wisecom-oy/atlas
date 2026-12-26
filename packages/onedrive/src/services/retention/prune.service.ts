import { inject, injectable } from 'inversify';
import type {
  OneDriveFileVersionIndexRepository,
  OneDriveManifestRepository,
  OwnerLeasePort,
  SnapshotPruneOptions,
  SnapshotPruneResult,
  SnapshotPruneUseCase,
  TenantContextFactory,
} from '@wisecom/atlas-types';
import {
  ONEDRIVE_FILE_VERSION_INDEX_REPOSITORY_TOKEN,
  ONEDRIVE_MANIFEST_REPOSITORY_TOKEN,
  OWNER_LEASE_TOKEN,
  TENANT_CONTEXT_FACTORY_TOKEN,
} from '@wisecom/atlas-types';
import { run_owner_deletion } from '@wisecom/atlas-core/services/deletion/shared/leased-owner-deletion';
import { prune_owner_snapshots } from '@wisecom/atlas-core/services/retention/snapshot-prune-run';
import { normalize_owner_id } from '@wisecom/atlas-core/services/shared/identifier-normalization';
import { onedrive_prune_target } from '@/services/retention/prune-target';

/** Removes a OneDrive owner's snapshots older than a cut-off and keeps the newer ones restorable. */
@injectable()
export class OneDriveSnapshotPruneService implements SnapshotPruneUseCase {
  constructor(
    @inject(TENANT_CONTEXT_FACTORY_TOKEN) private readonly _tenant_factory: TenantContextFactory,
    @inject(ONEDRIVE_MANIFEST_REPOSITORY_TOKEN)
    private readonly _manifests: OneDriveManifestRepository,
    @inject(ONEDRIVE_FILE_VERSION_INDEX_REPOSITORY_TOKEN)
    private readonly _indexes: OneDriveFileVersionIndexRepository,
    @inject(OWNER_LEASE_TOKEN) private readonly _leases: OwnerLeasePort,
  ) {}

  /**
   * Prunes one owner under its lease, as a snapshot delete does, so it is refused with
   * `OwnerBusyError` while another operation holds it. See `prune_owner_snapshots`.
   */
  async prune_snapshots(
    tenant_id: string,
    owner_id: string,
    options: SnapshotPruneOptions,
  ): Promise<SnapshotPruneResult> {
    owner_id = normalize_owner_id(owner_id);
    return run_owner_deletion(
      { tenant_factory: this._tenant_factory, leases: this._leases },
      tenant_id,
      { workload: 'onedrive', owner_id: owner_id },
      (ctx, lease) =>
        prune_owner_snapshots(
          onedrive_prune_target(ctx, this._manifests, this._indexes, owner_id),
          lease,
          options,
        ),
    );
  }
}
