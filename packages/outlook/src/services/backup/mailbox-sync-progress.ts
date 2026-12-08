import type { SyncOptions, TenantContext } from '@wisecom/atlas-types';
import { emit_operation_progress } from '@wisecom/atlas-core/services/shared/run-lifecycle/operation-progress';
import { resolve_progress_reporter } from '@/services/shared/backup-progress-resolver';
import type { MailboxSource, MailboxSyncRun } from '@/services/backup/mailbox-sync-run';
import type { MailboxSyncPlan } from '@/services/backup/mailbox-sync-plan';
import { mark_progress_interrupted } from '@/services/backup/outlook-interrupted-result';

const always_false = (): boolean => false;

/** The tenant context and mailbox source a backup run reads through. */
export interface MailboxSyncScope extends MailboxSource {
  readonly ctx: TenantContext;
}

/**
 * Opens the run's progress reporter over the planned folders, announces the processing phase, and
 * returns what every folder sync of the run shares.
 */
export function start_mailbox_sync_run(
  scope: MailboxSyncScope,
  options: SyncOptions,
  plan: MailboxSyncPlan,
): MailboxSyncRun {
  const should_interrupt = (): boolean =>
    options.should_interrupt?.() === true || options.abort_signal?.aborted === true;
  const should_force_stop: () => boolean = options.should_force_stop ?? always_false;

  const folders = plan.folder_selection.folders;
  const progress = resolve_progress_reporter(options, folders, plan.resume.mode);
  const global_total = folders.reduce((sum, f) => sum + f.total_item_count, 0);
  emit_operation_progress(options, {
    operation: 'backup',
    workload: 'outlook',
    phase: 'processing',
    processed: 0,
    total: global_total,
  });

  return {
    ctx: scope.ctx,
    connector: scope.connector,
    tenant_id: scope.tenant_id,
    owner_id: scope.owner_id,
    options,
    progress,
    saved_links: plan.resume.saved_links,
    previous_entry_count: plan.resume.previous_entry_count,
    global_total,
    sync_start: plan.sync_start,
    should_interrupt,
    should_force_stop,
  };
}

/**
 * Marks the folders left pending as interrupted when the run was, closes the dashboard, and
 * announces the finalizing phase. Returns whether the run was interrupted.
 */
export function finish_mailbox_folder_progress(run: MailboxSyncRun, processed: number): boolean {
  const interrupted = mark_progress_interrupted(run.progress, run.should_interrupt());
  run.progress.finish(processed);
  emit_operation_progress(run.options, {
    operation: 'backup',
    workload: 'outlook',
    phase: 'finalizing',
    processed,
    total: run.global_total,
  });
  return interrupted;
}

/**
 * Announces the run's terminal phase, interrupted when it was interrupted before persisting or is
 * now, and returns that state.
 */
export function announce_mailbox_sync_end(
  run: MailboxSyncRun,
  processed: number,
  interrupted_before_persist: boolean,
): boolean {
  const interrupted = interrupted_before_persist || run.should_interrupt();
  emit_operation_progress(run.options, {
    operation: 'backup',
    workload: 'outlook',
    phase: interrupted ? 'interrupted' : 'completed',
    processed,
    total: run.global_total,
  });
  return interrupted;
}
