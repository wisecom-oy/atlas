import type { TeamsGraphResource } from '@/domain/teams/manifest';
import type {
  TeamsConnector,
  TeamsHostedContent,
  TeamsRootChange,
} from '@/ports/teams/connector.port';
import type { TeamRef } from '@/ports/teams/team-ref.port';
import { graph_error } from '@/testing/graph-traffic/stub-graph-client';

/** The connector calls a team backup makes: every method but the tenant-wide `list_teams`. */
export type TeamsBackupConnector = Omit<TeamsConnector, 'list_teams'>;

/**
 * One connector call and where it was addressed: the tenant and team of its ref, plus the
 * channel, root and reply when the ref or message locator names them.
 */
export interface TeamsConnectorCall {
  readonly method: keyof TeamsBackupConnector;
  readonly tenant_id: string;
  readonly team_id: string;
  readonly channel_id?: string;
  readonly root_id?: string;
  readonly reply_id?: string;
}

/** What the stub's Graph holds. Tests change the fields between runs to script later reads. */
export interface StubTeamsGraph {
  team: TeamsGraphResource;
  channels: TeamsGraphResource[];
  /** Channels a read by id still finds, listed or not. */
  existing_channel_ids: string[];
  /** The root messages a channel holds, which a `/messages` listing returns. */
  roots: TeamsGraphResource[];
  /** The roots a delta read reports changed; every root in `roots` when unset. */
  delta_roots?: TeamsGraphResource[] | undefined;
  /** The replies every root has. */
  replies: TeamsGraphResource[];
  /** Hosted content by id; a download of any other id answers 404. */
  hosted: Record<string, TeamsHostedContent>;
}

/** A recording team connector and the calls made to it so far. */
export interface StubTeamsConnector {
  readonly connector: TeamsBackupConnector;
  readonly graph: StubTeamsGraph;
  /** Every call in order, with where it was addressed. */
  readonly calls: TeamsConnectorCall[];
}

/** A team or channel ref, or a message locator. */
type AddressedRef = TeamRef & {
  readonly channel_id?: string;
  readonly root_id?: string;
  readonly reply_id?: string | undefined;
};

/** The tenant, team, channel, root and reply a ref or locator names, without other fields. */
function address_of(ref: AddressedRef): Omit<TeamsConnectorCall, 'method'> {
  return {
    tenant_id: ref.tenant_id,
    team_id: ref.team_id,
    ...(ref.channel_id === undefined ? {} : { channel_id: ref.channel_id }),
    ...(ref.root_id === undefined ? {} : { root_id: ref.root_id }),
    ...(ref.reply_id === undefined ? {} : { reply_id: ref.reply_id }),
  };
}

/** A live root change for each root in `roots`. */
function root_changes(roots: readonly TeamsGraphResource[]): TeamsRootChange[] {
  return roots.map((root) => ({ root, deleted: false }));
}

/**
 * A team connector over `graph`, recording where each call was addressed. Delta reads end with a
 * fixed delta link, and a Files folder lookup finds none.
 */
export function stub_teams_connector(graph: StubTeamsGraph): StubTeamsConnector {
  const calls: TeamsConnectorCall[] = [];
  const record = (method: keyof TeamsBackupConnector, ref: AddressedRef): void => {
    calls.push({ method, ...address_of(ref) });
  };
  const connector: TeamsBackupConnector = {
    get_team: async (team) => {
      record('get_team', team);
      return graph.team;
    },
    list_team_members: async (team) => {
      record('list_team_members', team);
      return [];
    },
    list_channels: async (team) => {
      record('list_channels', team);
      return [...graph.channels];
    },
    channel_exists: async (channel) => {
      record('channel_exists', channel);
      return graph.existing_channel_ids.includes(channel.channel_id);
    },
    list_channel_members: async (channel) => {
      record('list_channel_members', channel);
      return [];
    },
    list_channel_tabs: async (channel) => {
      record('list_channel_tabs', channel);
      return [];
    },
    get_channel_files_folder: async (channel) => {
      record('get_channel_files_folder', channel);
      return undefined;
    },
    list_channel_shared_teams: async (channel) => {
      record('list_channel_shared_teams', channel);
      return [];
    },
    fetch_message_delta_page: async (channel) => {
      record('fetch_message_delta_page', channel);
      return { roots: root_changes(graph.delta_roots ?? graph.roots), delta_link: 'delta-link' };
    },
    list_channel_messages_page: async (channel) => {
      record('list_channel_messages_page', channel);
      return { roots: root_changes(graph.roots) };
    },
    get_channel_message: async (channel, root_id) => {
      record('get_channel_message', { ...channel, root_id });
      const root = graph.roots.find((candidate) => candidate.id === root_id);
      return root === undefined
        ? { status: 'not_found' }
        : { status: 'found', change: { root, deleted: false } };
    },
    list_replies: async (channel, root_id) => {
      record('list_replies', { ...channel, root_id });
      return [...graph.replies];
    },
    list_hosted_contents: async (locator) => {
      record('list_hosted_contents', locator);
      return Object.entries(graph.hosted).map(([id, item]) => ({
        id,
        contentType: item.content_type,
      }));
    },
    download_hosted_content: async (locator, hosted_id) => {
      record('download_hosted_content', locator);
      const item = graph.hosted[hosted_id];
      if (item === undefined) throw graph_error(404, 'NotFound');
      return item;
    },
  };
  return { connector, graph, calls };
}
