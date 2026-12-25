import type { TeamsChannelIndexEntry } from '@wisecom/atlas-types';
import {
  merge_channel_entries,
  merge_incomplete_channel_ids,
} from '@/services/backup/channel-entry-merger';
import type { ChannelRunState } from '@/services/backup/channel-run-loop';
import type {
  RunStartingPoint,
  TeamBackupRun,
  TeamListing,
} from '@/services/backup/team-backup-run';
import {
  persist_team_snapshot,
  type ChannelSave,
  type SnapshotPersistResult,
} from '@/services/backup/team-snapshot-persister';

/** What the channel step left for the index: the loop state, the merged channels, the saves. */
export interface IndexContent {
  readonly state: ChannelRunState;
  readonly channels: TeamsChannelIndexEntry[];
  readonly saves: readonly ChannelSave[];
}

/**
 * Merges this run's saved channel entries with the listing and the previous index into the channel
 * list the new index holds.
 */
export function merge_run_channels(
  run: TeamBackupRun,
  listing: TeamListing,
  start: RunStartingPoint,
  saves: readonly ChannelSave[],
): TeamsChannelIndexEntry[] {
  return merge_channel_entries({
    channels: listing.all_channels,
    processed: new Map(saves.map((save) => [save.channel_id, save.entry])),
    previous: start.baseline.previous?.channels,
    unlisted_present_ids: start.unlisted.present_ids,
    backup_at: run.backup_at.toISOString(),
  });
}

/** Writes the team's index and advances the saved channels' cursors. */
export async function persist_team_index(
  run: TeamBackupRun,
  listing: TeamListing,
  start: RunStartingPoint,
  content: IndexContent,
): Promise<SnapshotPersistResult> {
  const { ports, settings } = run;
  return persist_team_snapshot(
    run.ctx,
    {
      indexes: ports.indexes,
      cursors: ports.cursors,
      checkpoints: ports.checkpoints,
      checkpoint_ctx: settings.checkpoint_ctx,
      lease: run.lease,
    },
    {
      tenant_id: run.tenant_id,
      team_id: run.team_id,
      team_display_name: run.options.team_display_name ?? listing.team.displayName,
      backup_at: run.backup_at,
      team: listing.team,
      members: listing.members,
      channels: content.channels,
      incomplete_channel_ids: merge_incomplete_channel_ids(
        listing.all_channels,
        content.state.records,
        start.baseline.previous?.incomplete_channel_ids,
        start.unlisted.present_ids,
      ),
      previous: start.baseline.previous,
      force_snapshot:
        run.options.force_full === true &&
        !content.state.interrupted &&
        content.state.errors.length === 0,
      saves: content.saves,
      object_lock: settings.object_lock,
    },
  );
}
