import type {
  ManifestEntry,
  OutcomeUnknownMessage,
  RestoredMessageReport,
} from '@wisecom/atlas-types';
import { is_active_run_cancelled } from '@wisecom/atlas-core/services/shared/graph-traffic/graph-request-context';
import { emit_operation_progress } from '@wisecom/atlas-core/services/shared/run-lifecycle/operation-progress';
import { calc_rate } from '@wisecom/atlas-core/services/shared/run-lifecycle/progress-rate';
import { append_all } from '@wisecom/atlas-core/utils/append-all';
import {
  type EntryRestoreOutcome,
  restore_one_entry,
} from '@/services/restore/restore-execution-orchestrator';
import { is_restore_run_stop, type RestoreRunStop } from '@/services/restore/restore-run-stop';
import { attachment_shortfall_warning } from '@/services/restore/restored-message-report';
import {
  unknown_attachment_creates,
  unknown_message_create,
} from '@/services/restore/outcome-unknown-messages';
import { WriteOutcomeUnknownError } from '@wisecom/atlas-types';
import type { FolderRestoreScope } from '@/services/restore/mailbox-restore-run';

/** What one folder's restore produced. */
export interface FolderRestoreTally {
  restored: number;
  attachments: number;
  readonly errors: string[];
  readonly attachment_errors: string[];
  readonly messages: RestoredMessageReport[];
  readonly warnings: string[];
  /** Messages and attachments among the errors whose create may have committed (issue #893). */
  readonly outcome_unknown: OutcomeUnknownMessage[];
  /** What stopped the folder before its last message; it ends the restore (#871, #1230). */
  stop?: RestoreRunStop;
}

/** Where a folder sits in the run, for the dashboard and progress events. */
export interface FolderRestorePosition {
  readonly folder_index: number;
  /** Messages the run restored before this folder. */
  readonly global_before: number;
  readonly global_total: number;
  readonly start: number;
}

/**
 * Restores all entries for a single folder, updating dashboard per-message. Stops at an
 * `AuthError`, a `MailboxNotLicensedError` or a `StorageReadFailure` and returns it as `stop`, with
 * what came before. A message refused in a mailbox that accepted another write fails alone (issue #1161).
 */
export async function restore_folder_entries(
  run: FolderRestoreScope,
  target_folder_id: string,
  entries: ManifestEntry[],
  position: FolderRestorePosition,
  is_interrupted: () => boolean,
): Promise<FolderRestoreTally> {
  const tally = empty_tally();

  for (const entry of entries) {
    if (is_interrupted()) break;
    try {
      const outcome = await restore_one_entry(run, target_folder_id, entry);
      run.refusals.record_accepted_write();
      record_restored_message(tally, entry, target_folder_id, outcome);
    } catch (err) {
      const failure = run.refusals.attribute_item(err);
      if (!record_failed_message(tally, entry, target_folder_id, failure)) break;
    }
    report_message_progress(run, position, tally, entry);
    if (tally.stop !== undefined) break;
  }

  return tally;
}

/** A tally with nothing restored yet. */
function empty_tally(): FolderRestoreTally {
  return {
    restored: 0,
    attachments: 0,
    errors: [],
    attachment_errors: [],
    messages: [],
    warnings: [],
    outcome_unknown: [],
  };
}

/** Adds a created message to the tally, with the attachments it is missing. */
function record_restored_message(
  tally: FolderRestoreTally,
  entry: ManifestEntry,
  target_folder_id: string,
  outcome: EntryRestoreOutcome,
): void {
  tally.restored++;
  tally.attachments += outcome.att;
  // The message landed, so this is not an entry failure, but the mailbox is missing content
  // the snapshot holds. Reporting it keeps the run out of a clean exit (issue #341).
  append_all(
    tally.attachment_errors,
    outcome.attachment_errors.map((e) => `${entry.object_id}: ${e}`),
  );
  append_all(
    tally.outcome_unknown,
    unknown_attachment_creates(
      entry.object_id,
      target_folder_id,
      outcome.attachment_outcome_unknown,
      `${entry.object_id}: `,
    ),
  );
  tally.messages.push(outcome.report);
  const shortfall = attachment_shortfall_warning(outcome.report);
  if (shortfall) tally.warnings.push(shortfall);
  if (outcome.refusal !== undefined) tally.stop = outcome.refusal;
}

/**
 * Records a message that was not created. Returns false when the folder stops without reporting
 * progress for it: a create cut short by Ctrl+C is the run stopping, not a failed message (#682),
 * unless the create was sent and may have committed, which is named either way (issue #893).
 * A refusal for the whole mailbox or a storage failure would fail every later message the same
 * way, so it is kept on the tally to end the restore (issues #871, #1230).
 */
function record_failed_message(
  tally: FolderRestoreTally,
  entry: ManifestEntry,
  target_folder_id: string,
  err: unknown,
): boolean {
  const may_exist = err instanceof WriteOutcomeUnknownError;
  if (is_active_run_cancelled() && !may_exist) return false;
  if (is_restore_run_stop(err)) {
    tally.stop = err;
    return false;
  }
  const line = `${entry.object_id}: ${err instanceof Error ? err.message : String(err)}`;
  tally.errors.push(line);
  const unknown = unknown_message_create(entry.object_id, target_folder_id, line, err);
  if (unknown !== undefined) tally.outcome_unknown.push(unknown);
  return !is_active_run_cancelled();
}

/** Updates the dashboard and emits the progress event after one message. */
function report_message_progress(
  run: FolderRestoreScope,
  progress: FolderRestorePosition,
  tally: FolderRestoreTally,
  entry: ManifestEntry,
): void {
  const gp = progress.global_before + tally.restored;
  const rate = calc_rate(gp, Date.now() - progress.start);
  const eta = rate > 0 ? (progress.global_total - gp) / rate : 0;
  run.dashboard.update_active(progress.folder_index, {
    transferred: tally.restored,
    attachments: tally.attachments,
    rate,
    eta_seconds: eta,
  });
  run.dashboard.update_total(gp, progress.global_total, rate, eta);
  emit_operation_progress(run.control, {
    operation: 'restore',
    workload: 'outlook',
    phase: 'processing',
    processed: gp,
    total: progress.global_total,
    current: entry.subject ?? entry.object_id,
    rate,
  });
}
