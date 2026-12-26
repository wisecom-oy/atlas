import type {
  HeldOwnerLease,
  Manifest,
  ManifestRepository,
  SyncOptions,
  TenantContext,
} from '@wisecom/atlas-types';
import {
  apply_run_retention,
  type RetentionExtension,
} from '@wisecom/atlas-core/services/shared/object-lock/run-object-lock';
import {
  extend_snapshot_retention,
  type ReferencedSnapshot,
  type RetentionExtensionOutcome,
} from '@wisecom/atlas-core/services/shared/retention-extension/extend-snapshot-retention';
import { select_needed_snapshots } from '@wisecom/atlas-core/services/shared/snapshot-manifests/chain-manifest-reads';
import type { MailboxSyncRun } from '@/services/backup/mailbox-sync-run';
import { fold_snapshot_chain } from '@/services/shared/manifest-chain';
import { message_content_keys } from '@/services/shared/manifest-content-keys';

/** The context and options a mailbox run writes with, and what it extends retention with. */
export interface MailboxRunRetention {
  readonly ctx: TenantContext;
  readonly options: SyncOptions;
  readonly extension?: RetentionExtension | undefined;
}

/**
 * Prepares a run that extends retention: its writes are noted, and its lock policy comes from the
 * request, because the policy a caller computed has a new retain-until instant in every run and
 * would extend every object every time. Any other run keeps its context and options.
 */
export async function prepare_mailbox_retention(
  ctx: TenantContext,
  options: SyncOptions,
): Promise<MailboxRunRetention> {
  if (options.object_lock_request?.extend_retention !== true) return { ctx, options };
  const { ctx: locking_ctx, extension } = await apply_run_retention(
    ctx,
    options.object_lock_request,
  );
  return {
    ctx: locking_ctx,
    options: { ...options, object_lock_policy: extension?.policy },
    extension,
  };
}

/**
 * Locks what the mailbox's newest snapshot reuses until the run's retain-until instant. Undefined
 * when the run did not ask for it. Runs after the manifest and delta cursor are saved.
 */
export async function extend_mailbox_retention(
  lease: HeldOwnerLease,
  run: Pick<MailboxSyncRun, 'options' | 'should_interrupt'>,
  extension: RetentionExtension | undefined,
  source: MailboxSnapshotSource,
): Promise<RetentionExtensionOutcome | undefined> {
  if (extension === undefined) return undefined;
  const { ctx, owner_id } = source;
  return extend_snapshot_retention(
    {
      ctx,
      lease,
      owner: { workload: 'outlook', owner_id },
      extension,
      force_full: run.options.force_full === true,
      should_interrupt: run.should_interrupt,
    },
    mailbox_snapshot_references(source),
  );
}

/** The mailbox, and what its run left as the newest snapshot. */
export interface MailboxSnapshotSource {
  readonly ctx: TenantContext;
  readonly owner_id: string;
  readonly manifests: ManifestRepository;
  /** The manifest the run wrote; undefined when it left the head in place. */
  readonly written: Manifest | undefined;
  readonly newest_snapshot_id: string;
  readonly previous_snapshot_id: string | undefined;
}

/** What the mailbox's newest snapshot references: its chain's manifests and every live message. */
function mailbox_snapshot_references({
  ctx,
  owner_id,
  manifests,
  written,
  newest_snapshot_id,
  previous_snapshot_id,
}: MailboxSnapshotSource): ReferencedSnapshot {
  return {
    snapshot_id: newest_snapshot_id,
    previous_snapshot_id,
    documents: async (): Promise<string[]> => {
      const { summaries } = await manifests.list_snapshot_summaries(ctx, owner_id);
      return select_needed_snapshots(summaries, newest_snapshot_id).map((row) => row.manifest_key);
    },
    content: async (): Promise<string[]> => {
      // The backup already warned of a gap. What is left of the chain is still worth locking.
      const options = { allow_incomplete: true };
      const { entries } = await fold_snapshot_chain(manifests, ctx, newest_snapshot_id, options);
      return entries.flatMap(message_content_keys);
    },
    added_content: async () => (written?.entries ?? []).flatMap(message_content_keys),
  };
}
