import { DataKeyMissingError } from '@wisecom/atlas-types';
import type {
  BackupUseCase,
  MailboxBackupOutcome,
  StorageFullError,
  SyncOptions,
  SyncResult,
  TenantBackupOptions,
  TenantMailbox,
  TenantProgressReporter,
} from '@wisecom/atlas-types';
import { logger } from '@wisecom/atlas-core/utils/logger';
import { calc_rate } from '@wisecom/atlas-core/services/shared/run-lifecycle/progress-rate';
import { find_storage_full_error } from '@wisecom/atlas-core/services/shared/error-classification/storage-full';
import { create_mailbox_progress_adapter } from '@/services/backup/tenant-backup-progress-adapter';

/** What every worker of one tenant backup shares: the tenant, the caller's options and controls. */
export interface TenantBackupPass {
  readonly backup: BackupUseCase;
  readonly tenant_id: string;
  readonly options: TenantBackupOptions;
  readonly start: number;
  readonly should_interrupt: () => boolean;
  readonly should_force_stop: () => boolean;
  readonly progress: TenantProgressReporter | undefined;
}

/**
 * What the workers of one tenant backup share and update: the mailboxes not yet taken, every
 * outcome, the errors that stop the whole run, and the counts the totals are built from.
 */
export interface TenantBackupTally {
  readonly pending: TenantMailbox[];
  readonly outcomes: MailboxBackupOutcome[];
  capacity: StorageFullError | undefined;
  /** The tenant's data key is lost, so every other mailbox would be refused too (issue #1216). */
  missing_key: DataKeyMissingError | undefined;
  done_count: number;
  error_count: number;
  stored: number;
  deduplicated: number;
}

/** Queues the mailboxes to back up; the outcomes already reported count as failures. */
export function create_tenant_backup_tally(
  mailboxes: readonly TenantMailbox[],
  outcomes: MailboxBackupOutcome[],
): TenantBackupTally {
  return {
    pending: [...mailboxes],
    outcomes,
    capacity: undefined,
    missing_key: undefined,
    done_count: 0,
    error_count: outcomes.length,
    stored: 0,
    deduplicated: 0,
  };
}

/** Starts `worker_count` workers over the shared queue and waits for all of them to stop. */
export async function run_mailbox_workers(
  pass: TenantBackupPass,
  tally: TenantBackupTally,
  worker_count: number,
): Promise<void> {
  const workers: Promise<void>[] = [];
  for (let i = 0; i < worker_count; i++) {
    workers.push(run_mailbox_worker(pass, tally, i));
  }
  await Promise.all(workers);
}

/**
 * Takes mailboxes off the queue one at a time and backs each up, until the queue is empty, storage
 * is full, the data key is missing or the run is interrupted. A mailbox that fails is recorded and
 * the next one is taken.
 */
async function run_mailbox_worker(
  pass: TenantBackupPass,
  tally: TenantBackupTally,
  slot: number,
): Promise<void> {
  while (!is_run_stopped(tally) && tally.pending.length > 0 && !pass.should_interrupt()) {
    const mailbox = tally.pending.shift()!;
    pass.progress?.mark_mailbox_active(slot, mailbox.mail);

    try {
      const result = await pass.backup.sync_mailbox(
        pass.tenant_id,
        mailbox.user_id,
        build_mailbox_sync_options(pass, slot, mailbox),
      );
      record_mailbox_success(pass, tally, slot, mailbox, result);
    } catch (err) {
      record_mailbox_failure(pass, tally, slot, mailbox, err);
    }

    report_tenant_totals(pass, tally);
  }
}

function is_run_stopped(tally: TenantBackupTally): boolean {
  return tally.capacity !== undefined || tally.missing_key !== undefined;
}

/** The options one mailbox's backup runs with, its progress routed to the worker's slot. */
function build_mailbox_sync_options(
  pass: TenantBackupPass,
  slot: number,
  mailbox: TenantMailbox,
): SyncOptions {
  const { options } = pass;
  return {
    owner_email: mailbox.mail,
    owner_display_name: mailbox.display_name,
    force_full: options.force_full,
    page_size: options.page_size,
    object_lock_request: options.object_lock_request,
    object_lock_policy: options.object_lock_policy,
    should_interrupt: pass.should_interrupt,
    should_force_stop: pass.should_force_stop,
    create_progress: create_mailbox_progress_adapter(slot, pass.progress),
  };
}

/** Counts a mailbox that backed up, marks its slot done, and records its result. */
function record_mailbox_success(
  pass: TenantBackupPass,
  tally: TenantBackupTally,
  slot: number,
  mailbox: TenantMailbox,
  result: SyncResult,
): void {
  tally.stored += result.summary.stored;
  tally.deduplicated += result.summary.deduplicated;
  tally.done_count++;
  pass.progress?.mark_mailbox_done(
    slot,
    mailbox.mail,
    result.summary.stored,
    result.summary.deduplicated,
  );
  tally.outcomes.push({ owner_id: mailbox.user_id, owner_email: mailbox.mail, result });
}

/**
 * Counts a mailbox that failed, marks its slot failed, records and logs the error, and keeps the
 * first error that stops the whole run, so the workers stop taking mailboxes.
 */
function record_mailbox_failure(
  pass: TenantBackupPass,
  tally: TenantBackupTally,
  slot: number,
  mailbox: TenantMailbox,
  err: unknown,
): void {
  tally.capacity ??= find_storage_full_error(err);
  if (err instanceof DataKeyMissingError) tally.missing_key ??= err;
  const msg = err instanceof Error ? err.message : String(err);
  tally.error_count++;
  pass.progress?.mark_mailbox_error(slot, mailbox.mail, msg);
  tally.outcomes.push({ owner_id: mailbox.user_id, owner_email: mailbox.mail, error: msg });
  logger.error(`Mailbox ${mailbox.mail} failed: ${msg}`);
}

/** Reports the run's done, failed and pending counts with its rate and ETA. */
function report_tenant_totals(pass: TenantBackupPass, tally: TenantBackupTally): void {
  const elapsed = Date.now() - pass.start;
  const rate = calc_rate(tally.stored + tally.deduplicated, elapsed);
  const eta =
    rate > 0
      ? (tally.pending.length * (elapsed / Math.max(tally.done_count + tally.error_count, 1))) /
        1000
      : 0;
  pass.progress?.update_totals(
    tally.done_count,
    tally.error_count,
    tally.pending.length,
    rate,
    eta,
  );
}
