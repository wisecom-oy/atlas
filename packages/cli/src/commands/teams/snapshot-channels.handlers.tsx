import type { Container } from 'inversify';
import { logger } from '@wisecom/atlas-core';
import type {
  TeamsCatalogUseCase,
  TeamsChannelIndexEntry,
  TeamsSnapshotIndex,
  TeamsSnapshotListing,
} from '@wisecom/atlas-types';
import { NotFoundError, TEAMS_CATALOG_USE_CASE_TOKEN } from '@wisecom/atlas-types';
import { report_unreadable_keys, report_unsupported_keys } from '@/command-unreadable-objects';
import { print_json, run_with_json_logging } from '@/commands/shared/json-output';
import {
  print_snapshot_entry_lines,
  type SnapshotEntryLine,
} from '@/commands/shared/snapshot-entry-lines';
import { resolve_tenant_id } from '@/commands/sharepoint/command.handlers';
import type { TeamsTenantOptions } from '@/commands/teams/command.handlers';
import { banner_title } from '@/ui/banner-title';
import { Banner } from '@/ui/components/banner';
import { render_static_view } from '@/ui/render';

export interface TeamsSnapshotChannelsOptions extends TeamsTenantOptions {
  team: string;
  snapshot: string;
  names?: boolean;
  json?: boolean;
}

/**
 * Lists the channels one Teams snapshot holds, each with the ID `teams read --channel` takes.
 * Reads the team's snapshot indexes from storage through `list_teams_snapshots`; no Graph call.
 */
export async function execute_teams_snapshot_channels(
  container: Container,
  options: TeamsSnapshotChannelsOptions,
): Promise<void> {
  const tenant_id = resolve_tenant_id(container, options);
  const catalog = container.get<TeamsCatalogUseCase>(TEAMS_CATALOG_USE_CASE_TOKEN);
  const json = options.json === true;
  const listing = await run_with_json_logging(json, () =>
    catalog.list_teams_snapshots(tenant_id, options.team),
  );
  const index = listing.indexes.find((candidate) => candidate.snapshot_id === options.snapshot);
  if (index === undefined) {
    report_missing_snapshot(listing, options);
    return;
  }

  if (json) {
    print_json(snapshot_channels_record(index, options.names === true));
  } else {
    await print_snapshot_channels(index, options);
  }
  report_unreadable_keys(listing.unreadable_keys);
  report_unsupported_keys(listing.unsupported_keys);
}

/**
 * Names the indexes that could not be read, since the snapshot may be one of them (exit 9), or
 * refuses a snapshot the team does not have with `NotFoundError` (exit 7).
 */
function report_missing_snapshot(
  listing: TeamsSnapshotListing,
  options: TeamsSnapshotChannelsOptions,
): void {
  if (listing.unreadable_keys.length === 0 && listing.unsupported_keys.length === 0) {
    throw new NotFoundError(
      `Teams snapshot ${options.snapshot} not found for team ${options.team}`,
    );
  }
  logger.error(
    `Snapshot ${options.snapshot} is not among the readable indexes of team ${options.team}; ` +
      'it may be one of the indexes named below',
  );
  report_unreadable_keys(listing.unreadable_keys);
  report_unsupported_keys(listing.unsupported_keys);
}

/** One channel as `--json` prints it. */
interface SnapshotChannelRecord {
  readonly channel_id: string;
  /** Only with `-N`: channel names are user-chosen labels, hidden like the formatted list. */
  readonly display_name?: string | undefined;
  readonly deleted_at: string | undefined;
  readonly incomplete: boolean;
  readonly thread_count: number;
  readonly message_count: number;
  readonly size_bytes: number;
}

/** The snapshot's channels as `--json` prints them; storage keys and checksums are left out. */
function snapshot_channels_record(
  index: TeamsSnapshotIndex,
  reveal_names: boolean,
): {
  team_id: string;
  snapshot_id: string;
  channels: SnapshotChannelRecord[];
} {
  const incomplete = new Set(index.incomplete_channel_ids ?? []);
  return {
    team_id: index.team_id,
    snapshot_id: index.snapshot_id,
    channels: index.channels.map((channel) => ({
      channel_id: channel.channel_id,
      ...(reveal_names ? { display_name: channel.display_name } : {}),
      deleted_at: channel.deleted_at,
      incomplete: incomplete.has(channel.channel_id),
      thread_count: channel.thread_count,
      message_count: channel.message_count,
      size_bytes: channel.size_bytes,
    })),
  };
}

async function print_snapshot_channels(
  index: TeamsSnapshotIndex,
  options: TeamsSnapshotChannelsOptions,
): Promise<void> {
  await render_static_view(<Banner title={banner_title('teams', 'Snapshot')} />);
  logger.info(
    `Snapshot ${index.snapshot_id} of team ${index.team_id}, created ` +
      `${index.created_at.toISOString()}: ${index.channels.length} channel(s)\n`,
  );
  if (index.channels.length === 0) return;
  const reveal = options.names === true;
  const incomplete = new Set(index.incomplete_channel_ids ?? []);
  print_snapshot_entry_lines(
    index.channels.map((channel) => channel_entry_line(channel, incomplete, reveal)),
    true,
  );
  console.log('');
  if (!reveal) logger.info('Channel names hidden for data protection. Use -N to reveal.');
  logger.info(
    `Read one with: atlas teams read --team ${options.team} -s ${options.snapshot} ` +
      '--channel <channel-id>',
  );
}

/** The listing line of one channel: its ID, then name, thread count, and coverage markers. */
function channel_entry_line(
  channel: TeamsChannelIndexEntry,
  incomplete: ReadonlySet<string>,
  reveal_names: boolean,
): SnapshotEntryLine {
  const markers = [
    channel.deleted_at === undefined ? '' : `[deleted ${channel.deleted_at}]`,
    incomplete.has(channel.channel_id) ? '[incomplete]' : '',
  ].filter(Boolean);
  return {
    id: channel.channel_id,
    fields: [
      reveal_names ? (channel.display_name ?? '(no name)') : 'HIDDEN',
      `${channel.thread_count} thread(s)`,
      markers.join(' '),
    ],
  };
}
