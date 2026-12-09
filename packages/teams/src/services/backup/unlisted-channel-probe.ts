import type { TeamsConnector, TeamsGraphResource, TeamsSnapshotIndex } from '@wisecom/atlas-types';
import { channel_ref_of } from '@/services/backup/team-ref-builder';

/** Where the probe reads channels from. */
export interface UnlistedChannelSource {
  readonly connector: TeamsConnector;
  readonly tenant_id: string;
  readonly team_id: string;
}

/** What the run learned about backed-up channels this run's listing did not return. */
export interface UnlistedChannelProbe {
  /** Channels Graph still has. Their entries are kept as they were, never marked deleted. */
  readonly present_ids: ReadonlySet<string>;
  /** One error per channel in `present_ids`, so the run reports itself incomplete. */
  readonly errors: string[];
}

/**
 * Reads by id every channel the previous snapshot holds as live that this run's listing left out.
 * Graph cannot count a team's channels, so a short listing looks complete; only a 404 shows the
 * channel is gone (issue #853). Channels are read one at a time, so a large gap stays within the
 * team's request budget. Costs one request per vanished channel, once: a tombstoned channel is
 * not read again.
 */
export async function probe_unlisted_channels(
  source: UnlistedChannelSource,
  previous: TeamsSnapshotIndex | undefined,
  listed: readonly TeamsGraphResource[],
): Promise<UnlistedChannelProbe> {
  const listed_ids = new Set(listed.map((channel) => channel.id));
  const present_ids = new Set<string>();
  const errors: string[] = [];
  const previous_channels = new Map(previous?.channels.map((entry) => [entry.channel_id, entry]));
  const previous_ids = new Set([
    ...previous_channels.keys(),
    ...(previous?.incomplete_channel_ids ?? []),
  ]);
  for (const id of previous_ids) {
    const entry = previous_channels.get(id);
    if (entry?.deleted_at !== undefined || listed_ids.has(id)) continue;
    const exists = await source.connector.channel_exists(channel_ref_of(source, id));
    if (!exists) continue;
    present_ids.add(id);
    const disposition = entry
      ? 'its previous backup is kept unchanged'
      : 'no shard has been captured yet';
    errors.push(
      `Channel ${entry?.display_name ?? id} is missing from the channel listing of team ${source.team_id} but still exists; ${disposition}`,
    );
  }
  return { present_ids, errors };
}
