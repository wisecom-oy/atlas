import { rethrow_if_retry_exhausted } from '@wisecom/atlas-m365-graph';
import type { TeamsChannelShard, TeamsFilesFolderRef } from '@wisecom/atlas-types';
import type { BackupRunScope } from '@/services/backup/backup-run-scope';
import { error_message } from '@/services/shared/error-message';
import { channel_ref_of } from '@/services/backup/team-ref-builder';

/**
 * Most runs between two lookups of a files folder Graph refused. The gap doubles from one run to
 * this many, so a refusal during an incident heals on the next run, and a tenant without
 * `Files.Read.All` repeats the refused lookup once every this many runs (issue #897).
 */
export const FILES_FOLDER_MAX_RECHECK_INTERVAL = 8;

/** The Files folder fields of a channel shard as resolved for this run, and the cursor's count. */
export interface FilesFolderState {
  readonly files_folder: TeamsFilesFolderRef | undefined;
  readonly files_folder_unavailable: true | undefined;
  /** Runs in a row the folder has been unavailable, this one included. Stored on the cursor. */
  readonly refused_runs: number | undefined;
}

/** What the previous run left for one channel's files folder. */
export interface PreviousFilesFolder {
  readonly shard: TeamsChannelShard | undefined;
  /** The cursor's count of runs the folder has been unavailable. Absent before #897. */
  readonly refused_runs: number | undefined;
}

/**
 * Resolves a channel's files folder for this run. A stored folder is reused unless `--full`. A
 * stored unavailable marker is reused, with a warning, until its next recheck run, when the lookup
 * is repeated. A lookup error keeps the previous state; an exhausted retry budget is a Graph outage
 * and fails the channel instead (issue #881).
 */
export async function resolve_files_folder(
  scope: BackupRunScope,
  channel_id: string,
  previous: PreviousFilesFolder,
  warnings: string[],
): Promise<FilesFolderState> {
  const shard = previous.shard;
  if (!scope.force_full && shard?.files_folder !== undefined) {
    return folder_found(shard.files_folder);
  }
  const marked = shard?.files_folder_unavailable === true;
  const run = marked ? stored_refused_runs(previous.refused_runs) + 1 : 1;
  if (marked && !scope.force_full && !is_files_folder_recheck_run(run)) {
    warnings.push(`Channel ${channel_id}: ${still_unavailable(run)}`);
    return folder_unavailable(run);
  }
  return look_up_files_folder(scope, channel_id, shard, run, warnings);
}

/**
 * True when the run that has seen the folder unavailable `run` times in a row looks it up again:
 * runs 1, 2, 4 and 8, then every eighth run.
 */
export function is_files_folder_recheck_run(run: number): boolean {
  if (run <= FILES_FOLDER_MAX_RECHECK_INTERVAL) return (run & (run - 1)) === 0;
  return run % FILES_FOLDER_MAX_RECHECK_INTERVAL === 0;
}

/** How many runs after `run` the next lookup comes. */
export function runs_until_files_folder_recheck(run: number): number {
  let next = run + 1;
  while (!is_files_folder_recheck_run(next)) next++;
  return next - run;
}

async function look_up_files_folder(
  scope: BackupRunScope,
  channel_id: string,
  shard: TeamsChannelShard | undefined,
  run: number,
  warnings: string[],
): Promise<FilesFolderState> {
  try {
    const found = await scope.connector.get_channel_files_folder(channel_ref_of(scope, channel_id));
    if (found !== 'unavailable') return folder_found(found);
    if (shard?.files_folder !== undefined) {
      // Only a --full run looks up a known folder. One refusal does not discard it.
      warnings.push(
        `Channel ${channel_id}: files folder not accessible (403); kept the folder an earlier run found`,
      );
      return folder_found(shard.files_folder);
    }
    warnings.push(`Channel ${channel_id}: ${still_unavailable(run)}`);
    return folder_unavailable(run);
  } catch (err) {
    rethrow_if_retry_exhausted(err);
    warnings.push(
      `Channel ${channel_id}: files folder not resolved (${error_message(err)}); kept the previous value`,
    );
    return shard?.files_folder_unavailable === true
      ? folder_unavailable(run)
      : folder_found(shard?.files_folder);
  }
}

/** The stored count, or 0 when it is absent or not a count, so the folder is looked up now. */
function stored_refused_runs(refused_runs: number | undefined): number {
  return Number.isSafeInteger(refused_runs) && refused_runs! > 0 ? refused_runs! : 0;
}

function still_unavailable(run: number): string {
  const next = runs_until_files_folder_recheck(run);
  const when = next === 1 ? 'next run' : `in ${next} runs`;
  return `files folder not accessible (403); looked up again ${when} or on a --full run`;
}

function folder_found(files_folder: TeamsFilesFolderRef | undefined): FilesFolderState {
  return { files_folder, files_folder_unavailable: undefined, refused_runs: undefined };
}

function folder_unavailable(run: number): FilesFolderState {
  return { files_folder: undefined, files_folder_unavailable: true, refused_runs: run };
}
