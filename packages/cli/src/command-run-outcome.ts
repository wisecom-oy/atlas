import { logger } from '@wisecom/atlas-core';

/**
 * Exit code for a run that produced a snapshot but is incomplete (per-item
 * errors or an interrupt). Distinct from fatal category exits so schedulers can
 * separate an incomplete result from an aborted run. Corso's fault model: a backup is
 * complete only when every error bucket is empty.
 */
export const EXIT_PARTIAL = 2;

/** The troubleshooting section on checking the target before restoring an item again. */
export const RESTORE_WRITES_SENT_ONCE_URL =
  'https://docs.atlas.wisecom.fi/troubleshooting#restore-writes-are-sent-once';

export interface RunOutcome {
  readonly errors: readonly string[];
  readonly warnings: readonly string[];
  readonly interrupted?: boolean;
  /**
   * Items that decrypted cleanly but did not match the checksum their manifest
   * records. A separate bucket because the item is still written, so the run
   * reports no error and used to exit 0, while the output is no longer known to
   * be the content that was backed up.
   */
  readonly integrity_failures?: readonly string[];
  /** How many of `errors` are restore items whose create may have committed (issue #893). */
  readonly outcome_unknown?: number;
}

/**
 * Prints per-item errors/warnings on stderr and sets the partial exit code
 * when the run is incomplete. Shared by Outlook, OneDrive, and SharePoint
 * backup, save, and restore commands so all three domains report identically.
 * Fatal failures throw and receive a category exit upstream; this only handles partial results.
 */
export function report_run_outcome(outcome: RunOutcome, item_noun: string): void {
  for (const warning of outcome.warnings) {
    logger.warn(`  ${warning}`);
  }
  for (const error of outcome.errors) {
    logger.error(`  ${item_noun} error: ${error}`);
  }

  const integrity_failures = outcome.integrity_failures ?? [];
  for (const failure of integrity_failures) {
    logger.error(`  ${item_noun} integrity failure: ${failure}`);
  }

  report_outcome_unknown(outcome.outcome_unknown ?? 0, item_noun);

  if (outcome.interrupted) {
    logger.warn('Run interrupted before all items were processed');
  }

  const incomplete =
    outcome.errors.length > 0 || integrity_failures.length > 0 || outcome.interrupted === true;
  if (!incomplete) return;
  process.exitCode = EXIT_PARTIAL;
  // An interrupt is already reported above. The summary is for item failures only.
  if (outcome.errors.length === 0 && integrity_failures.length === 0) return;

  const suffix = outcome.interrupted === true ? ' (interrupted)' : '';
  const counts = [
    `${outcome.errors.length} ${item_noun} error(s)`,
    ...(integrity_failures.length > 0 ? [`${integrity_failures.length} integrity failure(s)`] : []),
  ].join(', ');
  logger.error(`Run incomplete: ${counts}${suffix} -- exit ${EXIT_PARTIAL}`);
}

/**
 * Says how many restore items may exist in the target although their create failed, and where to
 * read what to check, so an operator checks those items before a rerun leaves a second copy
 * (issue #893). Sets no exit code: each such item is also an error, which already exits 2.
 */
export function report_outcome_unknown(count: number, item_noun: string): void {
  if (count <= 0) return;
  logger.warn(
    `Outcome unknown: ${count} ${item_noun}(s) may exist in the target although the restore ` +
      `reported an error. Check the target before restoring them again: ${RESTORE_WRITES_SENT_ONCE_URL}`,
  );
}

/**
 * Reports items a restore or export dropped, and exits partial.
 *
 * Restore and save count a failed item as `files_skipped` rather than an error,
 * so before this the command printed a warning and exited `0`. That is how #143
 * hid: streaming decrypt aborted on every file over 4 MB, `save` wrote an empty
 * archive, and both the operator's cron job and the nightly E2E run saw success.
 */
export function report_skipped_items(skipped: number, item_noun: string): void {
  if (skipped <= 0) return;
  logger.error(`${item_noun}s skipped: ${skipped} -- exit ${EXIT_PARTIAL}`);
  process.exitCode = EXIT_PARTIAL;
}

/**
 * Names each `--file-filter` value that matched no file while other values did, and exits partial
 * unless a stronger code is already set. A filter that matched nothing at all is a NotFoundError
 * from the service instead (issue #707).
 */
export function report_unmatched_file_filters(unmatched: readonly string[] | undefined): void {
  if (!unmatched || unmatched.length === 0) return;
  for (const value of unmatched) {
    logger.error(`  File filter "${value}" matched no file in the snapshot`);
  }
  logger.error(`File filters unmatched: ${unmatched.length} -- exit ${EXIT_PARTIAL}`);
  if (!process.exitCode) process.exitCode = EXIT_PARTIAL;
}

/**
 * Names each `--event` or `--contact` value the snapshot does not hold while other values matched,
 * and exits partial unless a stronger code is already set. A selection that matched nothing at all
 * is a NotFoundError from the service instead (issue #1011).
 */
export function report_unmatched_item_ids(
  unmatched: readonly string[] | undefined,
  item_noun: string,
): void {
  if (!unmatched || unmatched.length === 0) return;
  for (const id of unmatched) {
    logger.error(`  ${item_noun} "${id}" is not in the snapshot`);
  }
  logger.error(`${item_noun}s unmatched: ${unmatched.length} -- exit ${EXIT_PARTIAL}`);
  if (!process.exitCode) process.exitCode = EXIT_PARTIAL;
}

/**
 * Prints a drive backup's verdict line. A damaged stored object makes the run UNHEALTHY even when
 * every item landed, as Teams does since #722: a HEALTHY line beside exit 9 hid the damage
 * (issue #709). An unhealthy run exits partial. A run whose only finding is a damaged object keeps
 * the exit 9 that `report_unreadable_keys` sets.
 */
export function report_backup_verdict(healthy: boolean, found_unreadable: boolean): void {
  if (healthy && !found_unreadable) {
    logger.success('Status: HEALTHY');
    return;
  }
  logger.error('Status: UNHEALTHY');
  // A ledger-only run has no error entry, so the verdict sets the exit code itself (#583).
  if (!healthy) process.exitCode = EXIT_PARTIAL;
}
