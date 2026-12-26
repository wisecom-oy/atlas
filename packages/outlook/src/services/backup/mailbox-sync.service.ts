import { normalize_owner_id } from '@wisecom/atlas-core/services/shared/identifier-normalization';
import { availability_probe_of } from '@wisecom/atlas-core/services/shared/graph-traffic/graph-item-attribution';
import { refuse_empty_folder_filter } from '@/services/shared/folder-filter-guard';
import { owner_mailbox_ref } from '@/services/shared/owner-mailbox-ref';
import { run_cancellable_backup } from '@wisecom/atlas-core/services/shared/run-lifecycle/cancellable-run';
import { inject, injectable } from 'inversify';
import type { TenantContextFactory } from '@wisecom/atlas-types';
import type { HeldOwnerLease, OwnerLeasePort } from '@wisecom/atlas-types';
import type { MailboxConnector, ManifestRepository } from '@wisecom/atlas-types';
import type { MailboxDeltaCursorRepository } from '@wisecom/atlas-types';
import {
  begin_operation_progress,
  finish_operation_progress,
} from '@wisecom/atlas-core/services/shared/run-lifecycle/operation-progress';
import type { MailboxSyncRun } from '@/services/backup/mailbox-sync-run';
import {
  persist_mailbox_run,
  type MailboxRunCommit,
  type MailboxRunOutcome,
} from '@/services/backup/mailbox-run-persister';
import {
  extend_mailbox_retention,
  prepare_mailbox_retention,
} from '@/services/backup/mailbox-run-retention';
import { count_run_objects, type RunChain } from '@/services/backup/run-object-count';
import {
  resolve_mailbox_sync_plan,
  type MailboxSyncPlan,
} from '@/services/backup/mailbox-sync-plan';
import {
  announce_mailbox_sync_end,
  finish_mailbox_folder_progress,
  start_mailbox_sync_run,
} from '@/services/backup/mailbox-sync-progress';
import {
  create_mailbox_sync_tally,
  sync_mailbox_folders,
} from '@/services/backup/mailbox-folder-sync-loop';
import { build_compared_run_manifest } from '@/services/backup/mailbox-run-manifest';
import { gap_full_read_warning, link_manifest_to_chain } from '@/services/backup/run-chain-link';
import { build_mailbox_sync_result } from '@/services/backup/mailbox-sync-result';
import { build_interrupted_result } from '@/services/backup/outlook-interrupted-result';
import type { BackupUseCase, SyncOptions, SyncResult } from '@wisecom/atlas-types';
import {
  TENANT_CONTEXT_FACTORY_TOKEN,
  MAILBOX_CONNECTOR_TOKEN,
  MANIFEST_REPOSITORY_TOKEN,
  MAILBOX_DELTA_CURSOR_REPOSITORY_TOKEN,
  OWNER_LEASE_TOKEN,
} from '@wisecom/atlas-types';

@injectable()
export class MailboxSyncService implements BackupUseCase {
  constructor(
    @inject(TENANT_CONTEXT_FACTORY_TOKEN) private readonly _tenant_factory: TenantContextFactory,
    @inject(MAILBOX_CONNECTOR_TOKEN) private readonly _connector: MailboxConnector,
    @inject(MANIFEST_REPOSITORY_TOKEN) private readonly _manifests: ManifestRepository,
    @inject(MAILBOX_DELTA_CURSOR_REPOSITORY_TOKEN)
    private readonly _cursors: MailboxDeltaCursorRepository,
    @inject(OWNER_LEASE_TOKEN) private readonly _leases: OwnerLeasePort,
  ) {}

  /**
   * Orchestrates a full or incremental mailbox backup across all (or filtered) folders.
   *
   * The run's abort signal is published to every Graph call inside it, so cancelling also ends a
   * Graph retry or throttle wait rather than only the next page (issue #673).
   *
   * The run holds the mailbox's lease through mailbox discovery and all subsequent reads and writes.
   *
   * @throws NotFoundError when the folder filter is empty or matches no folder.
   * @throws OwnerBusyError when another operation holds the mailbox's backup.
   * @throws GraphUnavailableError or ThrottledError once a Graph call has spent its retry budget.
   *   The run starts no further Graph calls, commits what it finished, then rejects (issue #881).
   */
  async sync_mailbox(
    tenant_id: string,
    owner_id: string,
    options: SyncOptions = {},
  ): Promise<SyncResult> {
    refuse_empty_folder_filter(options.folder_filter);
    owner_id = normalize_owner_id(owner_id);
    const cancelled = (): SyncResult => {
      finish_operation_progress(options, 'backup', 'outlook', 0, 0, true);
      return build_interrupted_result({ tenant_id, owner_id }, options);
    };
    if (begin_operation_progress(options, 'backup', 'outlook')) return cancelled();
    return run_cancellable_backup(
      options,
      () => this.run_sync(tenant_id, owner_id, options),
      cancelled,
      availability_probe_of(this._connector, owner_mailbox_ref({ tenant_id, owner_id })),
    );
  }

  /**
   * Runs one mailbox backup under the mailbox's lease: plans it, syncs its folders, builds and
   * commits the manifest and delta cursor, extends retention when asked to, then reports. The lease
   * is released and the tenant context destroyed however the run ends.
   */
  private async run_sync(
    tenant_id: string,
    owner_id: string,
    requested: SyncOptions,
  ): Promise<SyncResult> {
    const tenant_ctx = await this._tenant_factory.create(tenant_id);
    let lease: HeldOwnerLease | undefined;
    try {
      lease = await this._leases.acquire(tenant_ctx, {
        workload: 'outlook',
        owner_id,
        operation: 'backup',
      });
      const { ctx, options, extension } = await prepare_mailbox_retention(tenant_ctx, requested);
      const sources = {
        connector: this._connector,
        manifests: this._manifests,
        cursors: this._cursors,
      };
      const mailbox = { tenant_id, owner_id };
      const plan = await resolve_mailbox_sync_plan(sources, ctx, lease, mailbox, options);
      const run = start_mailbox_sync_run(
        { ctx, connector: this._connector, tenant_id, owner_id },
        options,
        plan,
      );
      const tally = create_mailbox_sync_tally(plan.folder_selection.selector_errors);
      if (plan.missing_snapshot_ids.length > 0 && options.force_full !== true) {
        tally.warnings.push(gap_full_read_warning(plan.missing_snapshot_ids));
      }

      await sync_mailbox_folders(run, plan.folder_selection.folders, tally);

      const interrupted_before_persist = finish_mailbox_folder_progress(run, tally.processed);
      const chain = this.run_chain(run, plan);
      const { manifest: compared, uncompared_full_reads } = await build_compared_run_manifest(
        chain,
        plan,
        tally,
        options,
      );
      const { manifest, warning } = await link_manifest_to_chain(
        { chain, plan, tally, options },
        compared,
      );
      if (warning !== undefined) tally.warnings.push(warning);
      const persisted = await this.persist_run(lease, chain, plan, {
        manifest,
        uncompared_full_reads,
      });
      const retention = await extend_mailbox_retention(lease, run, extension, {
        ctx,
        owner_id,
        manifests: this._manifests,
        written: persisted.wrote_snapshot ? manifest : undefined,
        newest_snapshot_id: persisted.snapshot.id,
        previous_snapshot_id: plan.chain_rows.summaries[0]?.snapshot_id,
      });
      if (retention?.problem !== undefined) tally.folder_errors.push(retention.problem);
      const interrupted = announce_mailbox_sync_end(
        run,
        tally.processed,
        interrupted_before_persist,
      );
      return build_mailbox_sync_result(plan, tally, {
        manifest,
        snapshot: persisted.snapshot,
        interrupted,
        retention_extension: retention?.report,
      });
    } finally {
      await lease?.release();
      tenant_ctx.destroy();
    }
  }

  /**
   * Counts the messages of the snapshot the run reports, then commits the manifest and the delta
   * cursor under the lease.
   */
  private async persist_run(
    lease: HeldOwnerLease,
    chain: RunChain,
    plan: MailboxSyncPlan,
    produced: Pick<MailboxRunCommit, 'manifest' | 'uncompared_full_reads'>,
  ): Promise<MailboxRunOutcome> {
    const previous = plan.resume.previous;
    const object_count = await count_run_objects(chain, produced.manifest, previous);
    const stores = { manifests: this._manifests, cursors: this._cursors };
    return persist_mailbox_run(stores, chain.ctx, lease, {
      ...produced,
      snapshot: plan.snapshot,
      previous,
      object_count,
    });
  }

  /** The mailbox's snapshots before the run, as the run compares and counts them. */
  private run_chain({ ctx, owner_id }: MailboxSyncRun, plan: MailboxSyncPlan): RunChain {
    return {
      ctx,
      owner_id,
      rows: plan.chain_rows.summaries,
      read_manifest: (c, key) => this._manifests.read_manifest_at(c, key),
    };
  }
}
