import { inject, injectable } from 'inversify';
import type {
  CalendarManifestRepository,
  OwnerLeasePort,
  SnapshotPruneOptions,
  SnapshotPruneResult,
  SnapshotPruneUseCase,
  TenantContextFactory,
} from '@wisecom/atlas-types';
import {
  CALENDAR_MANIFEST_REPOSITORY_TOKEN,
  OWNER_LEASE_TOKEN,
  TENANT_CONTEXT_FACTORY_TOKEN,
} from '@wisecom/atlas-types';
import { prune_full_snapshot_mailbox } from '@wisecom/atlas-core/services/retention/full-snapshot-prune-target';
import { calendar_prune_target } from '@/services/retention/prune-target';

/**
 * Removes a mailbox's calendar snapshots older than a cut-off, and the event and attachment objects
 * no kept snapshot references (issue #988).
 */
@injectable()
export class CalendarSnapshotPruneService implements SnapshotPruneUseCase {
  constructor(
    @inject(TENANT_CONTEXT_FACTORY_TOKEN) private readonly _tenant_factory: TenantContextFactory,
    @inject(CALENDAR_MANIFEST_REPOSITORY_TOKEN)
    private readonly _manifests: CalendarManifestRepository,
    @inject(OWNER_LEASE_TOKEN) private readonly _leases: OwnerLeasePort,
  ) {}

  /**
   * Prunes one mailbox under its calendar lease, as a snapshot delete does, so it is refused with
   * `OwnerBusyError` while a backup or restore holds it. See `prune_owner_snapshots`.
   */
  async prune_snapshots(
    tenant_id: string,
    mailbox_id: string,
    options: SnapshotPruneOptions,
  ): Promise<SnapshotPruneResult> {
    return prune_full_snapshot_mailbox(
      { tenant_factory: this._tenant_factory, leases: this._leases },
      'calendar',
      tenant_id,
      mailbox_id,
      options,
      (ctx, mailbox) => calendar_prune_target(ctx, this._manifests, mailbox),
    );
  }
}
