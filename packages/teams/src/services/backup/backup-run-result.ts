import type { TeamsBackupResult } from '@wisecom/atlas-types';
import type { BackupRunScope } from '@/services/backup/backup-run-scope';
import { build_channel_run_reports } from '@/services/backup/backup-run-report';
import {
  pending_failed_roots,
  summarize_run,
  type RunReport,
} from '@/services/backup/backup-run-summary';
import { select_channels, type ChannelRunState } from '@/services/backup/channel-run-loop';
import type {
  RunStartingPoint,
  TeamBackupRun,
  TeamListing,
} from '@/services/backup/team-backup-run';
import type { ChannelSave, SnapshotPersistResult } from '@/services/backup/team-snapshot-persister';

/** Everything a finished run produced, which its result reports on. */
export interface FinishedRun {
  /** `Date.now()` when the run began, for its elapsed time. */
  readonly started: number;
  readonly listing: TeamListing;
  readonly start: RunStartingPoint;
  readonly scope: BackupRunScope;
  readonly roots_applied: ReadonlyMap<string, number>;
  readonly state: ChannelRunState;
  readonly saves: readonly ChannelSave[];
  readonly persisted: SnapshotPersistResult;
}

/**
 * Builds the run's result: the index it wrote, whether it was interrupted, and a summary with the
 * failed roots the team still owes, per-channel outcomes, request counts and unreadable indexes.
 */
export function build_backup_result(run: TeamBackupRun, finished: FinishedRun): TeamsBackupResult {
  const { listing, start, state, persisted, saves } = finished;
  const failed_roots = pending_failed_roots(listing.owned, state.results, start.baseline);
  const elapsed_ms = Date.now() - finished.started;
  const report: RunReport = {
    elapsed_ms,
    channels: build_channel_run_reports(
      select_channels(listing.owned, run.options.channel_id),
      state,
      finished.roots_applied,
    ),
    requests: run.settings.stats.snapshot(elapsed_ms),
    ...(start.baseline.unreadable_keys.length > 0
      ? { unreadable_keys: start.baseline.unreadable_keys }
      : {}),
  };
  return {
    team_id: run.team_id,
    snapshot: persisted.index,
    interrupted: state.interrupted,
    summary: summarize_run(
      finished.scope,
      {
        state,
        failed_roots,
        ownership_warnings: listing.ownership_warnings,
        persisted,
        saves,
      },
      report,
    ),
  };
}
