import { retryable_items } from '@wisecom/atlas-core/services/shared/backup-item-tracking/failed-item-ledger';
import { rethrow_if_retry_exhausted } from '@wisecom/atlas-m365-graph';
import {
  TEAMS_FORMAT_VERSION,
  type FailedItemLedger,
  type TeamsChannelCheckpointHead,
  type TeamsChannelIndexEntry,
  type TeamsChannelShard,
  type TeamsGraphResource,
} from '@wisecom/atlas-types';
import type { BackupRunScope } from '@/services/backup/backup-run-scope';
import { read_channel_pages } from '@/services/backup/channel-root-reader';
import { resolve_files_folder } from '@/services/backup/files-folder-resolver';
import { open_channel_run, type ChannelRunStart } from '@/services/backup/channel-run-state';
import { channel_hosted_journal } from '@/services/backup/hosted-journal';
import type { HostedRecheck } from '@/services/backup/hosted-recheck';
import { shard_fingerprint } from '@/services/backup/shard-fingerprint';
import { error_message } from '@/services/shared/error-message';
import { append_all } from '@wisecom/atlas-core/utils/append-all';
import { channel_ref_of } from '@/services/backup/team-ref-builder';

/** What a channel starts from: its previous index entry and shard, and its stored cursor state. */
export interface ChannelStartState {
  readonly previous_entry: TeamsChannelIndexEntry | undefined;
  readonly previous_shard: TeamsChannelShard | undefined;
  /** The cursor's delta link, already trusted only when the cursor matches the previous shard. */
  readonly stored_link: string | undefined;
  readonly failed_roots: FailedItemLedger;
  readonly hosted_recheck: HostedRecheck;
  /** The cursor's count of runs the channel's files folder has been unavailable (#897). */
  readonly files_folder_refused_runs?: number | undefined;
  /** The previous shard's key when it could not be read and this run rebuilds the channel. */
  readonly unreadable_shard_key?: string | undefined;
}

/** What one channel backup produced. */
export interface ChannelBackupOutput {
  /** The channel's new shard. Saved by the persister unless `reused_entry` is set. */
  readonly shard: TeamsChannelShard;
  /** The previous index entry, when the new shard's content equals the previous shard's. */
  readonly reused_entry: TeamsChannelIndexEntry | undefined;
  /** Fresh link when the channel completed, otherwise the stored link so the next run re-reads. */
  readonly next_link: string | undefined;
  readonly interrupted: boolean;
  /** True when a valid checkpoint was loaded and this run continued it. */
  readonly resumed_from_checkpoint: boolean;
  /** The checkpoint head as last saved by this run. Undefined when none is in storage. */
  readonly checkpoint: TeamsChannelCheckpointHead | undefined;
  readonly failed_roots: FailedItemLedger;
  readonly hosted_recheck: HostedRecheck;
  /** Runs in a row the files folder has been unavailable, for the cursor. Undefined once found. */
  readonly files_folder_refused_runs?: number | undefined;
  readonly errors: string[];
  readonly warnings: string[];
  /** Carried from the start state, so the summary can report a shard repaired at the same key. */
  readonly unreadable_shard_key?: string | undefined;
}

/**
 * Backs up one channel: its metadata, then its root changes, into a new shard. `--full` reads every
 * root instead of following the stored link. A channel with a failed root or an interruption keeps
 * the stored link, so the next run presents those roots again.
 */
export async function backup_channel(
  scope: BackupRunScope,
  channel: TeamsGraphResource,
  start: ChannelStartState,
): Promise<ChannelBackupOutput> {
  const channel_ref = channel_ref_of(scope, channel.id);
  const warnings: string[] = [];
  // A standard channel's members are the team's members; listing them again repeats the team list.
  const standard = channel.membershipType === 'standard';
  const members = standard ? [] : await scope.connector.list_channel_members(channel_ref);
  const tabs = await scope.connector.list_channel_tabs(channel_ref);
  const folder = await resolve_files_folder(
    scope,
    channel.id,
    { shard: start.previous_shard, refused_runs: start.files_folder_refused_runs },
    warnings,
  );
  const shared_with_teams = await resolve_shared_teams(
    scope,
    channel,
    start.previous_shard,
    warnings,
  );
  const has_email = typeof channel.email === 'string' && channel.email !== '';
  const mode = scope.force_full || start.stored_link === undefined || !has_email ? 'full' : 'delta';
  const run = await open_channel_run(
    scope,
    channel.id,
    {
      baseline_shard_key: start.previous_entry?.shard_key,
      stored_link: start.stored_link,
      threads: start.previous_shard?.threads ?? {},
      failed_roots: start.failed_roots,
      hosted_recheck: start.hosted_recheck,
    } satisfies ChannelRunStart,
    mode,
    has_email,
  );
  const interrupted = await read_channel_pages(
    { ...scope, hosted_journal: channel_hosted_journal(scope, run) },
    channel,
    run,
  );
  if (run.mode === 'full') scope.counters.channels_full_read++;
  append_all(warnings, run.state.warnings);
  const complete = !interrupted && retryable_items(run.state.failed_roots, channel.id).length === 0;
  const shard: TeamsChannelShard = {
    format_version: TEAMS_FORMAT_VERSION,
    team_id: scope.team_id,
    channel_id: channel.id,
    channel,
    members,
    members_from_team: standard || undefined,
    tabs,
    files_folder: folder.files_folder,
    files_folder_unavailable: folder.files_folder_unavailable,
    shared_with_teams,
    read_mode: run.mode,
    threads: run.state.threads,
  };
  return {
    shard,
    reused_entry: reused_entry(shard, start),
    next_link: complete ? run.pending_delta_link : start.stored_link,
    interrupted,
    resumed_from_checkpoint: run.resumed,
    checkpoint: run.head,
    failed_roots: run.state.failed_roots,
    hosted_recheck: run.state.hosted_recheck,
    files_folder_refused_runs: folder.refused_runs,
    errors: run.state.errors,
    warnings,
    unreadable_shard_key: start.unreadable_shard_key,
  };
}

/**
 * Returns the previous entry, with its deletion marker cleared, when the new shard holds the same
 * content as the previous shard. Such a channel needs no new shard and no new index entry.
 */
function reused_entry(
  shard: TeamsChannelShard,
  start: ChannelStartState,
): TeamsChannelIndexEntry | undefined {
  if (start.previous_entry === undefined || start.previous_shard === undefined) {
    return undefined;
  }
  if (shard_fingerprint(shard) !== shard_fingerprint(start.previous_shard)) {
    return undefined;
  }
  return { ...start.previous_entry, deleted_at: undefined };
}

/**
 * Lists the teams a shared channel is shared with. A lookup failure keeps the previous value; an
 * exhausted retry budget is a Graph outage and fails the channel instead (issue #881).
 */
async function resolve_shared_teams(
  scope: BackupRunScope,
  channel: TeamsGraphResource,
  previous: TeamsChannelShard | undefined,
  warnings: string[],
): Promise<TeamsGraphResource[] | undefined> {
  if (channel.membershipType !== 'shared') {
    return undefined;
  }
  try {
    return await scope.connector.list_channel_shared_teams(channel_ref_of(scope, channel.id));
  } catch (err) {
    rethrow_if_retry_exhausted(err);
    warnings.push(
      `Channel ${channel.id}: shared teams not resolved (${error_message(err)}); kept the previous value`,
    );
    return previous?.shared_with_teams;
  }
}
