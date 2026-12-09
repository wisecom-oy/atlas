import type {
  HeldOwnerLease,
  ReadableSnapshotSummaries,
  SnapshotPruneOptions,
  SnapshotPruneResult,
  TenantContext,
} from '@wisecom/atlas-types';
import {
  run_owner_deletion,
  type LeasedDeletionPorts,
} from '@/services/deletion/shared/leased-owner-deletion';
import { prune_owner_snapshots } from '@/services/retention/snapshot-prune-run';
import { normalize_owner_id } from '@/services/shared/identifier-normalization';
import {
  complete_snapshot_prune_target,
  type PrunableSnapshot,
} from '@/services/retention/complete-snapshot-prune-target';
import type {
  RetainableSnapshotSummary,
  SnapshotPruneTarget,
} from '@/services/retention/snapshot-prune-target';
import type {
  FullSnapshotManifest,
  FullSnapshotWorkload,
} from '@/services/shared/full-snapshot/full-snapshot-manifest-store';

/** The manifest repository calls a full snapshot prune makes; Contacts and Calendar satisfy it. */
export interface FullSnapshotPruneManifests<M extends FullSnapshotManifest> {
  list_snapshot_summaries(
    ctx: TenantContext,
    mailbox_id: string,
  ): Promise<ReadableSnapshotSummaries<RetainableSnapshotSummary>>;
  read_manifest_at(ctx: TenantContext, storage_key: string): Promise<M | undefined>;
  forget_snapshot_summary(
    ctx: TenantContext,
    mailbox_id: string,
    snapshot_id: string,
    lease?: HeldOwnerLease,
  ): Promise<void>;
}

/** One mailbox of a full snapshot workload, as its prune sees it. */
export interface FullSnapshotPruneOwner<M extends FullSnapshotManifest> {
  /** Workload name for operator-facing messages, e.g. `Contacts`. */
  readonly label: string;
  readonly ctx: TenantContext;
  readonly mailbox_id: string;
  readonly manifests: FullSnapshotPruneManifests<M>;
  /** The prefix holding exactly this mailbox's manifests. */
  readonly manifest_prefix: string;
  /** Prefixes holding content only this mailbox's manifests reference. */
  readonly content_prefixes: readonly string[];
  /** Every content key one manifest references: entry bodies and their attachments or photos. */
  readonly references_of: (manifest: M) => Iterable<string | undefined>;
}

/**
 * Builds the prune's view of one mailbox of a Contacts or Calendar workload, whose manifests each
 * list every item the snapshot holds. See `complete_snapshot_prune_target`.
 */
export function full_snapshot_prune_target<M extends FullSnapshotManifest>(
  owner: FullSnapshotPruneOwner<M>,
): SnapshotPruneTarget<PrunableSnapshot<M>> {
  const { ctx, mailbox_id, manifests } = owner;
  return complete_snapshot_prune_target({
    label: owner.label,
    ctx,
    manifest_prefix: owner.manifest_prefix,
    content_prefixes: owner.content_prefixes,
    list_summaries: () => manifests.list_snapshot_summaries(ctx, mailbox_id),
    read_manifest: async (key) => {
      const manifest = await manifests.read_manifest_at(ctx, key);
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
        await manifests.forget_snapshot_summary(ctx, mailbox_id, snapshot_id, lease);
      }
    },
    references_of: owner.references_of,
  });
}

/**
 * Prunes one mailbox of a Contacts or Calendar workload under the mailbox's lease, as a snapshot
 * delete does, so it is refused with `OwnerBusyError` while a backup or restore holds it. See
 * `prune_owner_snapshots`.
 */
export async function prune_full_snapshot_mailbox<M extends FullSnapshotManifest>(
  ports: LeasedDeletionPorts,
  workload: FullSnapshotWorkload,
  tenant_id: string,
  mailbox_id: string,
  options: SnapshotPruneOptions,
  target_of: (ctx: TenantContext, mailbox: string) => SnapshotPruneTarget<PrunableSnapshot<M>>,
): Promise<SnapshotPruneResult> {
  const mailbox = normalize_owner_id(mailbox_id);
  return run_owner_deletion(ports, tenant_id, { workload, owner_id: mailbox }, (ctx, lease) =>
    prune_owner_snapshots(target_of(ctx, mailbox), lease, options),
  );
}
