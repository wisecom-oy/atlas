import { normalize_owner_id } from '@wisecom/atlas-core/services/shared/identifier-normalization';
import { run_cancellable } from '@wisecom/atlas-core/services/shared/run-lifecycle/cancellable-run';
import { inject, injectable } from 'inversify';
import type { TenantContextFactory } from '@wisecom/atlas-types';
import type { ManifestRepository } from '@wisecom/atlas-types';
import type { MailboxConnector } from '@wisecom/atlas-types';
import type { MailFolder, ManifestEntry } from '@wisecom/atlas-types';
import type { SaveUseCase, SaveResult, SaveOptions } from '@wisecom/atlas-types';
import {
  group_entries_by_folder,
  count_unique_folders,
} from '@/services/restore/folder-restore-planner';
import { resolve_folder_paths } from '@/services/shared/recorded-folder-catalog';
import { resolve_mailbox_entries } from '@/services/shared/mailbox-entry-resolver';
import {
  refuse_blank_message_ref,
  refuse_message_ref_in_mailbox_mode,
} from '@/services/shared/message-ref-guard';
import { resolve_snapshot_entries } from '@/services/shared/snapshot-entry-resolver';
import { backfill_missing_folder_ids } from '@/services/restore/restore-execution-orchestrator';
import { NoopTransferProgressReporter } from '@/services/shared/noop-transfer-progress-reporter';
import { logger } from '@wisecom/atlas-core/utils/logger';
import {
  TENANT_CONTEXT_FACTORY_TOKEN,
  MANIFEST_REPOSITORY_TOKEN,
  MAILBOX_CONNECTOR_TOKEN,
} from '@wisecom/atlas-types';
import {
  begin_operation_progress,
  emit_operation_progress,
  finish_operation_progress,
} from '@wisecom/atlas-core/services/shared/run-lifecycle/operation-progress';
import {
  resolve_save_target,
  settle_empty_save_target,
  settle_failed_save_target,
} from '@wisecom/atlas-core/services/shared/save-archive/save-archive-target';
import { save_entries_to_archive } from '@/services/save/save-entry-processor';
import type { ArchiveTarget } from '@/services/save/save-zip-writer';
import type { MailboxSaveRun, MailboxSaveScope } from '@/services/save/mailbox-save-run';

@injectable()
export class SaveService implements SaveUseCase {
  constructor(
    @inject(TENANT_CONTEXT_FACTORY_TOKEN) private readonly _tenant_factory: TenantContextFactory,
    @inject(MANIFEST_REPOSITORY_TOKEN) private readonly _manifests: ManifestRepository,
    @inject(MAILBOX_CONNECTOR_TOKEN) private readonly _connector: MailboxConnector,
  ) {}

  async save_snapshot(
    tenant_id: string,
    snapshot_id: string,
    options: SaveOptions = {},
  ): Promise<SaveResult> {
    // Under the run's abort signal, so Ctrl+C also ends a Graph retry or throttle wait (#682).
    return run_cancellable(
      options,
      () => this.save_snapshot_entries(tenant_id, snapshot_id, options),
      () => this.finish_interrupted_result(snapshot_id, options),
    );
  }

  /** Saves one snapshot, or the single message `message_ref` names, into the archive. */
  private async save_snapshot_entries(
    tenant_id: string,
    snapshot_id: string,
    options: SaveOptions,
  ): Promise<SaveResult> {
    const { target, output_path } = resolve_save_target(options, build_default_output_path);
    try {
      refuse_blank_message_ref(options.message_ref);
      if (begin_operation_progress(options, 'save', 'outlook')) {
        return await this.finish_empty_result(snapshot_id, options, target);
      }
      const ctx = await this._tenant_factory.create_readonly(tenant_id);
      try {
        const selected = await resolve_snapshot_entries(
          ctx,
          this._manifests,
          this._connector,
          { tenant_id, snapshot_id },
          options,
        );
        const { owner_id, entries, recorded_folders, chain_report } = selected;
        if (entries.length === 0) {
          logger.warn('No entries to save');
          const empty = await this.finish_empty_result(snapshot_id, options, target);
          return { ...empty, ...chain_report };
        }

        const saved = await this.save_batch(
          { ctx, tenant_id, owner_id, snapshot_id, options, target, output_path },
          entries,
          recorded_folders,
        );
        return { ...saved, ...chain_report };
      } finally {
        ctx.destroy();
      }
    } catch (err) {
      settle_failed_save_target(target);
      throw err;
    }
  }

  async save_mailbox(
    tenant_id: string,
    owner_id: string,
    options: SaveOptions = {},
  ): Promise<SaveResult> {
    return run_cancellable(
      options,
      () => this.save_mailbox_entries(tenant_id, owner_id, options),
      () => this.finish_interrupted_result('mailbox', options),
    );
  }

  /** Saves the merged, filtered entries of every snapshot of a mailbox into the archive. */
  private async save_mailbox_entries(
    tenant_id: string,
    owner_id: string,
    options: SaveOptions,
  ): Promise<SaveResult> {
    owner_id = normalize_owner_id(owner_id);
    const { target, output_path } = resolve_save_target(options, build_default_output_path);
    try {
      refuse_message_ref_in_mailbox_mode(options.message_ref);
      if (begin_operation_progress(options, 'save', 'outlook')) {
        return await this.finish_empty_result('mailbox', options, target);
      }
      const ctx = await this._tenant_factory.create_readonly(tenant_id);
      try {
        const {
          snapshot_count,
          entries: filtered,
          recorded_folders,
          chain_report,
        } = await resolve_mailbox_entries(
          ctx,
          this._manifests,
          this._connector,
          { tenant_id, owner_id },
          options,
        );
        if (snapshot_count === 0) {
          logger.warn('No snapshots found for this mailbox in the given date range');
          return await this.finish_empty_result('mailbox', options, target);
        }
        if (filtered.length === 0) {
          logger.warn('No entries to save after filtering');
          const empty = await this.finish_empty_result('mailbox', options, target);
          return { ...empty, ...chain_report };
        }

        logger.info(`Aggregated ${snapshot_count} snapshots -- ${filtered.length} unique messages`);

        const saved = await this.save_batch(
          { ctx, tenant_id, owner_id, snapshot_id: 'mailbox', options, target, output_path },
          filtered,
          recorded_folders,
        );
        return { ...saved, ...chain_report };
      } finally {
        ctx.destroy();
      }
    } catch (err) {
      settle_failed_save_target(target);
      throw err;
    }
  }

  private async save_batch(
    save: MailboxSaveScope,
    entries: ManifestEntry[],
    recorded_folders: readonly MailFolder[],
  ): Promise<SaveResult> {
    const { ctx, options, output_path } = save;
    // Backfilled first, so the folder map knows every folder it must name.
    await backfill_missing_folder_ids(ctx, entries);
    const folder_map = await resolve_folder_paths(
      {
        connector: this._connector,
        tenant_id: save.tenant_id,
        owner_id: save.owner_id,
        recorded_folders,
      },
      entries,
    );

    const groups = group_entries_by_folder(entries);
    const skip_integrity = options.skip_integrity_check ?? false;

    logger.info(
      `Saving ${entries.length} messages across ` +
        `${count_unique_folders(entries)} folders to ${output_path || '(stream)'}`,
    );

    if (skip_integrity) {
      logger.warn('Integrity verification is DISABLED (--skip-verify)');
    }

    const folder_summaries = [...groups.entries()].map(([fid, items]) => ({
      name: folder_map.get(fid) ?? fid.slice(0, 12),
      total_items: items.length,
    }));
    const dashboard =
      options.create_progress?.(folder_summaries) ?? new NoopTransferProgressReporter();

    return this.execute_save_loop(
      {
        ctx,
        snapshot_id: save.snapshot_id,
        target: save.target,
        output_path,
        output_mode: options.output_mode,
        skip_integrity,
        folder_map,
        dashboard,
        control: options,
      },
      groups,
    );
  }

  private async execute_save_loop(
    run: MailboxSaveRun,
    groups: Map<string, ManifestEntry[]>,
  ): Promise<SaveResult> {
    const { dashboard, control: options } = run;
    // Interruption arrives only through the options. A SIGINT listener of its own suppressed
    // Node's default exit, so a second Ctrl+C did nothing (issue #682).
    const is_interrupted = (): boolean =>
      options.should_interrupt?.() === true || options.abort_signal?.aborted === true;

    const result = await save_entries_to_archive(run, groups, is_interrupted);

    const { processed, ...save_result } = result;
    const interrupted = result.interrupted || is_interrupted();
    if (interrupted) dashboard.mark_all_pending_interrupted();
    dashboard.finish();
    emit_operation_progress(options, {
      operation: 'save',
      workload: 'outlook',
      phase: interrupted ? 'interrupted' : 'completed',
      processed,
      total: [...groups.values()].reduce((sum, entries) => sum + entries.length, 0),
    });

    return { ...save_result, snapshot_id: run.snapshot_id, interrupted };
  }

  private async finish_empty_result(
    snapshot_id: string,
    options: SaveOptions,
    target: ArchiveTarget,
  ): Promise<SaveResult> {
    const interrupted = finish_operation_progress(options, 'save', 'outlook', 0, 0);
    await settle_empty_save_target(target, interrupted);
    // No archive landed anywhere, so there is no path to report even when one was requested.
    return this.empty_result(snapshot_id, options.output_path ?? '', interrupted);
  }

  /** A run cancelled before its loop: the archive target was already settled as failed. */
  private finish_interrupted_result(snapshot_id: string, options: SaveOptions): SaveResult {
    finish_operation_progress(options, 'save', 'outlook', 0, 0, true);
    return this.empty_result(snapshot_id, '', true);
  }

  private empty_result(snapshot_id: string, output_path: string, interrupted = false): SaveResult {
    return {
      snapshot_id,
      saved_count: 0,
      attachment_count: 0,
      error_count: 0,
      errors: [],
      output_path,
      total_bytes: 0,
      integrity_failures: [],
      interrupted,
    };
  }
}

function build_default_output_path(): string {
  const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  return `Restore-${ts}.zip`;
}
