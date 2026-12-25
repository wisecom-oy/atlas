import type { ManifestEntry } from '@wisecom/atlas-types';
import type {
  OutcomeUnknownMessage,
  RestoreResult,
  RestoredMessageReport,
} from '@wisecom/atlas-types';
import { calc_rate } from '@wisecom/atlas-core/services/shared/run-lifecycle/progress-rate';
import { append_all } from '@wisecom/atlas-core/utils/append-all';
import {
  emit_operation_progress,
  finish_operation_progress,
} from '@wisecom/atlas-core/services/shared/run-lifecycle/operation-progress';
import { ensure_subfolder } from '@/services/restore/folder-restore-planner';
import { log_restore_summary } from '@/services/restore/restore-execution-orchestrator';
import {
  restore_folder_entries,
  type FolderRestoreTally,
} from '@/services/restore/folder-entries-restore';
import { throw_restore_run_stop, type RestoreRunStop } from '@/services/restore/restore-run-stop';
import { RestoreWriteRefusals } from '@wisecom/atlas-core/services/shared/restore-target/restore-write-refusals';
import { is_active_run_cancelled } from '@wisecom/atlas-core/services/shared/graph-traffic/graph-request-context';
import {
  is_run_fatal_error,
  type RunFatalError,
} from '@wisecom/atlas-core/services/shared/error-classification/run-fatal-error';
import type { OperationControlOptions, TransferProgressReporter } from '@wisecom/atlas-types';
import type { MailboxRestoreRun } from '@/services/restore/mailbox-restore-run';

/** True once the caller asked the run to stop, by flag or by abort signal. */
function is_run_interrupted(control: OperationControlOptions): boolean {
  return control.should_interrupt?.() === true || control.abort_signal?.aborted === true;
}

/**
 * Creates the restore-side folder for one source folder, or says why it could not be created. A
 * refusal for the whole mailbox is returned apart, since it ends the restore.
 */
async function open_target_folder(
  run: MailboxRestoreRun,
  fid: string,
  refusals: RestoreWriteRefusals,
): Promise<
  { readonly folder_id: string } | { readonly error: string } | { readonly refusal: RunFatalError }
> {
  try {
    const folder_id = await ensure_subfolder(run, fid);
    return { folder_id };
  } catch (thrown) {
    const err = refusals.attribute_container(thrown);
    // A refusal for the whole mailbox would refuse every later folder too (issue #871).
    if (is_run_fatal_error(err) && !is_active_run_cancelled()) return { refusal: err };
    const reason = err instanceof Error ? err.message : String(err);
    return { error: `folder ${run.folder_map.get(fid) ?? fid}: could not be created (${reason})` };
  }
}

/** What the run restored, for its summary line. */
interface RestoreRunSummary {
  readonly restored: number;
  readonly attachments: number;
  readonly errors: number;
  readonly start: number;
}

/**
 * Closes the dashboard and logs the summary of what was restored, then throws what stopped the
 * run, if anything did. The messages restored before it are in the summary, and the refusal or
 * storage error ends the command with its own code instead of a result that lists one failure per
 * remaining message (issues #871, #1230).
 */
function close_restore_run(
  dashboard: TransferProgressReporter,
  interrupted: boolean,
  stop: RestoreRunStop | undefined,
  summary: RestoreRunSummary,
): void {
  if (interrupted || stop !== undefined) dashboard.mark_all_pending_interrupted();
  dashboard.finish(summary.restored);
  log_restore_summary(summary.restored, summary.attachments, summary.errors, summary.start);
  if (stop !== undefined) throw_restore_run_stop(summary.restored, stop);
}

/** What every folder of one restore shares: its total, start time and interruption check. */
interface RestorePass {
  readonly global_total: number;
  readonly start: number;
  readonly is_interrupted: () => boolean;
  /** Tells a refused message or folder from a missing write grant (issue #1161). */
  readonly refusals: RestoreWriteRefusals;
}

/** What the restore has gathered across the folders it restored so far. */
interface RestoreRunTally {
  restored: number;
  attachments: number;
  errors: number;
  attachment_errors: number;
  readonly all_errors: string[];
  readonly messages: RestoredMessageReport[];
  readonly warnings: string[];
  readonly outcome_unknown: OutcomeUnknownMessage[];
  /** What stopped the run before its last message (issues #871, #1230). */
  stop: RestoreRunStop | undefined;
}

/**
 * Iterates folder groups and restores messages with dashboard progress.
 *
 * Interruption reaches it only through `should_interrupt` and `abort_signal`. Its own SIGINT
 * listener used to suppress Node's default exit, so no number of Ctrl+C presses ended a run
 * parked in a Graph wait (issue #682).
 *
 * An `AuthError`, a `MailboxNotLicensedError` or a storage failure stops the loop: no further
 * message or folder is sent, the summary of what was restored is logged, and the error is thrown
 * (issues #871, #1230).
 */
export async function execute_restore_loop(
  run: MailboxRestoreRun,
  groups: Map<string, ManifestEntry[]>,
): Promise<RestoreResult> {
  const tally = create_restore_run_tally();
  const pass = start_restore_pass(run, groups);
  await restore_folder_groups(run, groups, pass, tally);
  if (!pass.is_interrupted()) tally.stop ??= pass.refusals.missing_grant;
  const was_interrupted = finish_restore_run(run, pass, tally);
  return build_restore_result(run, tally, was_interrupted);
}

/** Starts an empty tally for the run. */
function create_restore_run_tally(): RestoreRunTally {
  return {
    restored: 0,
    attachments: 0,
    errors: 0,
    attachment_errors: 0,
    all_errors: [],
    messages: [],
    warnings: [],
    outcome_unknown: [],
    stop: undefined,
  };
}

/** Counts the messages to restore and announces the processing phase. */
function start_restore_pass(
  run: MailboxRestoreRun,
  groups: Map<string, ManifestEntry[]>,
): RestorePass {
  const { control } = run;
  const start = Date.now();
  const global_total = [...groups.values()].reduce((s, g) => s + g.length, 0);

  const is_interrupted = (): boolean => is_run_interrupted(control);

  emit_operation_progress(control, {
    operation: 'restore',
    workload: 'outlook',
    phase: 'processing',
    processed: 0,
    total: global_total,
  });
  const refusals = new RestoreWriteRefusals(run.root.created === true);
  return { global_total, start, is_interrupted, refusals };
}

/**
 * Restores each folder group in turn into the tally, until the run is interrupted or stopped. A
 * folder that cannot be created is recorded and the next one is restored.
 */
async function restore_folder_groups(
  run: MailboxRestoreRun,
  groups: Map<string, ManifestEntry[]>,
  pass: RestorePass,
  tally: RestoreRunTally,
): Promise<void> {
  const { dashboard } = run;
  const { is_interrupted } = pass;
  let folder_index = 0;
  for (const [fid, folder_items] of groups) {
    if (is_interrupted()) break;
    dashboard.mark_active(folder_index);

    // A folder that cannot be created costs its own messages, not the rest of the plan. The
    // drive restores have always degraded per folder; this was the one path where one Graph
    // 4xx on create_mail_folder aborted the run and left every later folder untouched, in a
    // state indistinguishable from an interrupt (issue #360).
    const target = await open_target_folder(run, fid, pass.refusals);
    // A create cut short by Ctrl+C is the run stopping, not a folder that cannot exist (#682).
    if (is_interrupted()) break;
    if ('refusal' in target) {
      tally.stop = target.refusal;
      break;
    }
    if ('error' in target) {
      record_unopened_folder(tally, target.error, folder_items.length);
      dashboard.mark_done(folder_index, 0, 0);
      folder_index++;
      continue;
    }

    const result = await restore_folder_entries(
      { ...run, refusals: pass.refusals },
      target.folder_id,
      folder_items,
      {
        folder_index,
        global_before: tally.restored,
        global_total: pass.global_total,
        start: pass.start,
      },
      is_interrupted,
    );
    record_restored_folder(tally, result);
    report_restore_total(run, pass, tally.restored);

    tally.stop = result.stop;
    if (tally.stop !== undefined || is_interrupted()) break;
    dashboard.mark_done(folder_index, result.restored, result.attachments);
    folder_index++;
  }
}

/**
 * Records a folder that could not be created: one error line for the folder, counted as every
 * message it held, so restored plus failed messages is what was selected (issue #1167).
 */
function record_unopened_folder(
  tally: RestoreRunTally,
  error: string,
  message_count: number,
): void {
  tally.all_errors.push(`${error}; ${message_count} message(s) not restored`);
  tally.errors += message_count;
}

/** Adds one restored folder's counts, errors, reports, warnings and unknown outcomes to the tally. */
function record_restored_folder(tally: RestoreRunTally, result: FolderRestoreTally): void {
  tally.restored += result.restored;
  tally.attachments += result.attachments;
  tally.errors += result.errors.length;
  append_all(tally.all_errors, result.errors);
  append_all(tally.all_errors, result.attachment_errors);
  tally.attachment_errors += result.attachment_errors.length;
  append_all(tally.messages, result.messages);
  append_all(tally.warnings, result.warnings);
  append_all(tally.outcome_unknown, result.outcome_unknown);
}

/** Updates the dashboard's overall progress, rate and ETA. */
function report_restore_total(run: MailboxRestoreRun, pass: RestorePass, restored: number): void {
  const rate = calc_rate(restored, Date.now() - pass.start);
  const eta = rate > 0 ? (pass.global_total - restored) / rate : 0;
  run.dashboard.update_total(restored, pass.global_total, rate, eta);
}

/**
 * Closes the dashboard and logs the summary, throwing what stopped the run if anything did, then
 * announces the terminal phase. Returns whether the run was interrupted.
 */
function finish_restore_run(
  run: MailboxRestoreRun,
  pass: RestorePass,
  tally: RestoreRunTally,
): boolean {
  const interrupted_before_finalization = pass.is_interrupted();
  close_restore_run(run.dashboard, interrupted_before_finalization, tally.stop, {
    restored: tally.restored,
    attachments: tally.attachments,
    errors: tally.errors,
    start: pass.start,
  });
  return finish_operation_progress(
    run.control,
    'restore',
    'outlook',
    tally.restored,
    pass.global_total,
    interrupted_before_finalization,
  );
}

/** Builds the restore's result from its tally. */
function build_restore_result(
  run: MailboxRestoreRun,
  tally: RestoreRunTally,
  was_interrupted: boolean,
): RestoreResult {
  return {
    snapshot_id: run.snapshot_id,
    restored_count: tally.restored,
    attachment_count: tally.attachments,
    error_count: tally.errors,
    attachment_error_count: tally.attachment_errors,
    errors: tally.all_errors,
    verification_warnings: tally.warnings,
    messages: tally.messages,
    restore_folder_name: run.root.display_name,
    outcome_unknown: tally.outcome_unknown,
    interrupted: was_interrupted,
  };
}
