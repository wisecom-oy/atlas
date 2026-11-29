import { inject, injectable } from 'inversify';
import type {
  ContactsManifestRepository,
  ContactsSnapshotManifest,
  OwnerLeasePort,
  SnapshotPruneOptions,
  SnapshotPruneResult,
  SnapshotPruneUseCase,
  TenantContext,
  TenantContextFactory,
} from '@wisecom/atlas-types';
import {
  CONTACTS_MANIFEST_REPOSITORY_TOKEN,
  OWNER_LEASE_TOKEN,
  TENANT_CONTEXT_FACTORY_TOKEN,
} from '@wisecom/atlas-types';
import { run_owner_deletion } from '@wisecom/atlas-core/services/deletion/shared/leased-owner-deletion';
import {
  complete_snapshot_prune_target,
  type PrunableSnapshot,
} from '@wisecom/atlas-core/services/retention/complete-snapshot-prune-target';
import type { SnapshotPruneTarget } from '@wisecom/atlas-core/services/retention/snapshot-prune-target';
import { prune_owner_snapshots } from '@wisecom/atlas-core/services/retention/snapshot-prune-run';
import { normalize_owner_id } from '@wisecom/atlas-core/services/shared/identifier-normalization';
import {
  contacts_data_prefix,
  contacts_manifest_prefix,
  contacts_photo_prefix,
} from '@/services/shared/storage-keys';

/**
 * Removes a mailbox's contacts snapshots older than a cut-off, and the contact and photo objects
 * no kept snapshot references (issue #988).
 */
@injectable()
export class ContactsSnapshotPruneService implements SnapshotPruneUseCase {
  constructor(
    @inject(TENANT_CONTEXT_FACTORY_TOKEN) private readonly _tenant_factory: TenantContextFactory,
    @inject(CONTACTS_MANIFEST_REPOSITORY_TOKEN)
    private readonly _manifests: ContactsManifestRepository,
    @inject(OWNER_LEASE_TOKEN) private readonly _leases: OwnerLeasePort,
  ) {}

  /**
   * Prunes one mailbox under its contacts lease, as a snapshot delete does, so it is refused with
   * `OwnerBusyError` while a backup or restore holds it. See `prune_owner_snapshots`.
   */
  async prune_snapshots(
    tenant_id: string,
    mailbox_id: string,
    options: SnapshotPruneOptions,
  ): Promise<SnapshotPruneResult> {
    const mailbox = normalize_owner_id(mailbox_id);
    return run_owner_deletion(
      { tenant_factory: this._tenant_factory, leases: this._leases },
      tenant_id,
      { workload: 'contacts', owner_id: mailbox },
      (ctx, lease) => prune_owner_snapshots(this.prune_target(ctx, mailbox), lease, options),
    );
  }

  private prune_target(
    ctx: TenantContext,
    mailbox: string,
  ): SnapshotPruneTarget<PrunableSnapshot<ContactsSnapshotManifest>> {
    return complete_snapshot_prune_target({
      label: 'Contacts',
      ctx,
      manifest_prefix: contacts_manifest_prefix(mailbox),
      content_prefixes: [contacts_data_prefix(mailbox), contacts_photo_prefix(mailbox)],
      list_summaries: () => this._manifests.list_snapshot_summaries(ctx, mailbox),
      read_manifest: async (key) => {
        const manifest = await this._manifests.read_manifest_at(ctx, key);
        return manifest === undefined
          ? undefined
          : {
              snapshot_id: manifest.snapshot_id,
              created_at: new Date(manifest.created_at),
              stored: manifest,
            };
      },
      forget_rows: async (snapshot_ids, lease) => {
        for (const snapshot_id of snapshot_ids) {
          await this._manifests.forget_snapshot_summary(ctx, mailbox, snapshot_id, lease);
        }
      },
      references_of: (manifest) =>
        manifest.entries.flatMap((entry) => [entry.storage_key, entry.photo_storage_key]),
    });
  }
}
