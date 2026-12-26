import { find_storage_full_error } from '@wisecom/atlas-core/services/shared/error-classification/storage-full';
import { is_graph_outage } from '@wisecom/atlas-core/services/shared/graph-traffic/graph-outage-latch';
import type {
  TeamsBackupOptions,
  TeamsBackupResult,
  TeamsBackupUseCase,
} from '@wisecom/atlas-types';
import {
  attached_unreadable_keys,
  AuthError,
  DataKeyMissingError,
  StorageFullError,
} from '@wisecom/atlas-types';
import { report_unreadable_keys } from '@/command-unreadable-objects';

/** Outcome of backing up a list of teams in turn. Each team's full result is reported, not kept. */
export interface TeamsBackupRun {
  all_healthy: boolean;
  interrupted: boolean;
  /** True when any team skipped a snapshot index it could not read. */
  found_unreadable: boolean;
  failed_teams: string[];
  fatal?: Error;
}

/**
 * Backs up each team in turn and hands each result to `report` as it finishes. A failing team is
 * recorded and the rest still run. A single-team run, an auth failure, a lost data key, or a Graph
 * outage (an exhausted retry budget) stops the run and is rethrown after reporting: with `--all`,
 * each later team would otherwise meet the same refusal or spend its own budget on the same outage
 * (issues #881 and #1216). Ctrl+C aborting the team in flight stops the run without recording the
 * cancelled team as failed.
 */
export async function run_team_backups(
  backup: TeamsBackupUseCase,
  tenant_id: string,
  team_ids: string[],
  base_options: TeamsBackupOptions,
  report: (result: TeamsBackupResult) => Promise<void>,
): Promise<TeamsBackupRun> {
  const run: TeamsBackupRun = {
    all_healthy: true,
    interrupted: false,
    found_unreadable: false,
    failed_teams: [],
  };
  for (const [index, team_id] of team_ids.entries()) {
    try {
      const result = await backup.backup_team(tenant_id, team_id, base_options);
      await report(result);
      run.all_healthy = run.all_healthy && result.summary.healthy;
      run.found_unreadable ||= (result.summary.unreadable_keys?.length ?? 0) > 0;
      if (result.interrupted || base_options.should_interrupt?.()) break;
    } catch (thrown) {
      record_team_failure(run, thrown, { team_ids, index, signal: base_options.abort_signal });
      if (run.fatal || run.interrupted) break;
    }
  }
  return run;
}

function record_team_failure(
  run: TeamsBackupRun,
  thrown: unknown,
  attempt: { team_ids: readonly string[]; index: number; signal?: AbortSignal | undefined },
): void {
  // An index report can set exit 9. The command's fatal failure takes precedence afterwards.
  const unreadable_keys = attached_unreadable_keys(thrown);
  report_unreadable_keys(unreadable_keys);
  run.found_unreadable ||= unreadable_keys.length > 0;

  const capacity = find_storage_full_error(thrown);
  if (capacity) {
    run.fatal = new StorageFullError({
      cause: capacity,
      unattempted_owners: attempt.team_ids.slice(attempt.index + 1),
    });
    return;
  }
  if (attempt.signal?.aborted) {
    run.all_healthy = false;
    run.interrupted = true;
    return;
  }
  const error = thrown instanceof Error ? thrown : new Error(String(thrown));
  const stops_every_team =
    error instanceof AuthError || error instanceof DataKeyMissingError || is_graph_outage(error);
  if (attempt.team_ids.length === 1 || stops_every_team) {
    run.fatal = error;
    return;
  }
  run.failed_teams.push(`${attempt.team_ids[attempt.index]}: ${error.message}`);
}
