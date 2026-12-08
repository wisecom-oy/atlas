import type { TeamsGraphResource } from '@wisecom/atlas-types';
import { append_all } from '@wisecom/atlas-core/utils/append-all';
import type { BackupRunScope } from '@/services/backup/backup-run-scope';
import { all_channels_foreign_errors } from '@/services/backup/channel-entry-merger';
import { process_channels, type ChannelRunState } from '@/services/backup/channel-run-loop';
import type {
  RunStartingPoint,
  TeamBackupRun,
  TeamListing,
} from '@/services/backup/team-backup-run';

/**
 * Backs up the owned channels, then folds into the loop state an interrupt raised after the loop,
 * the baseline's warnings, and the errors for a missing requested channel, a team whose channels
 * another tenant owns, and channels the listing left out.
 */
export async function process_owned_channels(
  run: TeamBackupRun,
  scope: BackupRunScope,
  listing: TeamListing,
  start: RunStartingPoint,
): Promise<ChannelRunState> {
  const { options, team_id } = run;
  const state = await process_channels(scope, listing.owned, {
    baseline: start.baseline,
    shards: run.ports.shards,
    options,
    concurrency: run.settings.concurrency,
  });
  state.interrupted = state.interrupted || scope.should_interrupt();
  append_all(state.warnings, start.baseline.warnings);
  append_all(
    state.errors,
    missing_channel_errors(options.channel_id, listing.all_channels, team_id),
  );
  append_all(
    state.errors,
    all_channels_foreign_errors(listing.all_channels, listing.owned, team_id),
  );
  append_all(state.errors, start.unlisted.errors);
  return state;
}

/** Reports a requested channel id that the team does not list. */
function missing_channel_errors(
  channel_id: string | undefined,
  channels: TeamsGraphResource[],
  team_id: string,
): string[] {
  if (channel_id === undefined || channels.some((c) => c.id === channel_id)) {
    return [];
  }
  return [`Channel ${channel_id} is not in team ${team_id}`];
}
