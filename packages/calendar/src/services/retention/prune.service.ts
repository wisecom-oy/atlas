import { inject, injectable } from 'inversify';
import type {
  CalendarManifestRepository,
  CalendarSnapshotManifest,
  OwnerLeasePort,
  SnapshotPruneOptions,
  SnapshotPruneResult,
  SnapshotPruneUseCase,
  TenantContext,
  TenantContextFactory,
} from '@wisecom/atlas-types';
import {
  CALENDAR_MANIFEST_REPOSITORY_TOKEN,
  OWNER_LEASE_TOKEN,
  TENANT_CONTEXT_FACTORY_TOKEN,
} from '@wisecom/atlas-types';
import type { PrunableSnapshot } from '@wisecom/atlas-core/services/retention/complete-snapshot-prune-target';
import {
  full_snapshot_prune_target,
  prune_full_snapshot_mailbox,
} from '@wisecom/atlas-core/services/retention/full-snapshot-prune-target';
import type { SnapshotPruneTarget } from '@wisecom/atlas-core/services/retention/snapshot-prune-target';
import {
  calendar_data_prefix,
  calendar_manifest_prefix,
  calendar_attachment_prefix,
} from '@/services/shared/storage-keys';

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
      (ctx, mailbox) => this.prune_target(ctx, mailbox),
    );
  }

  private prune_target(
    ctx: TenantContext,
    mailbox: string,
  ): SnapshotPruneTarget<PrunableSnapshot<CalendarSnapshotManifest>> {
    return full_snapshot_prune_target({
      label: 'Calendar',
      ctx,
      mailbox_id: mailbox,
      manifests: this._manifests,
      manifest_prefix: calendar_manifest_prefix(mailbox),
      content_prefixes: [calendar_data_prefix(mailbox), calendar_attachment_prefix(mailbox)],
      references_of: (manifest) =>
        manifest.entries.flatMap((entry) => [
          entry.storage_key,
          ...(entry.attachments ?? []).map((attachment) => attachment.storage_key),
        ]),
    });
  }
}
