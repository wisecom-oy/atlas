import { logger } from '@wisecom/atlas-core';
import type { ChainReadReport } from '@wisecom/atlas-types';
import { EXIT_PARTIAL } from '@/command-run-outcome';

/** Whether a restore or save went on without snapshots its own builds on. */
export function is_missing_snapshots({ missing_snapshot_ids }: ChainReadReport): boolean {
  return missing_snapshot_ids !== undefined && missing_snapshot_ids.length > 0;
}

/**
 * Names the missing snapshots an `--allow-incomplete` run went on without, and exits partial unless
 * a stronger code is already set, so its result never passes for a complete one (issue #1217).
 */
export function report_missing_snapshots({ missing_snapshot_ids }: ChainReadReport): void {
  if (missing_snapshot_ids === undefined || missing_snapshot_ids.length === 0) return;
  for (const id of missing_snapshot_ids) logger.error(`  Missing snapshot: ${id}`);
  logger.error(
    `The result is incomplete: ${missing_snapshot_ids.length} older snapshot(s) it builds on are ` +
      `missing. Items only they recorded are left out, and items they recorded as deleted or ` +
      `changed are in an older state -- exit ${EXIT_PARTIAL}`,
  );
  if (!process.exitCode) process.exitCode = EXIT_PARTIAL;
}

/**
 * Says that a verified snapshot could not be checked for missing older ones, because a release that
 * did not record them wrote part of its chain. Information only: it changes no exit code, and only
 * `verify` prints it, since that is the command that answers whether a snapshot is whole.
 */
export function note_unverified_chain({ chain_unverified }: ChainReadReport): void {
  if (chain_unverified !== true) return;
  logger.info(
    'Not checked for missing older snapshots: part of the chain was written by an Atlas release ' +
      'that did not record them. A backup with --full writes a snapshot that can be checked.',
  );
}

/** Says what to do about a snapshot that was refused because older ones are missing. */
export function log_chain_gap_hint(): void {
  logger.error('  Bring the missing manifests back from a copy of the bucket if you have one.');
  logger.error('  To take what is left, repeat a restore or save with --allow-incomplete.');
  logger.error('  The next backup reads everything again, and its snapshot is complete.');
  logger.error('  See "An older snapshot is missing" on the troubleshooting page of the docs.');
}
