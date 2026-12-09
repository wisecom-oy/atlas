import 'reflect-metadata';
import { Container } from 'inversify';
import { describe, expect, it } from 'vitest';
import { GRAPH_CLIENT_TOKEN } from '@wisecom/atlas-m365-graph';
import {
  TEAMS_CONNECTOR_TOKEN,
  TENANT_CONTEXT_FACTORY_TOKEN,
  THROTTLE_COORDINATOR_TOKEN,
  type TeamsConnector,
  type ThrottleCoordinator,
  type ThrottleScope,
} from '@wisecom/atlas-types';
import { stub_graph_client } from '@wisecom/atlas-types/testing/graph-traffic/stub-graph-client';
import { bind_teams } from '@/container';

/** A coordinator that never delays and records the owner scope of every wait. */
function scope_recorder(): { coordinator: ThrottleCoordinator; scopes: (string | undefined)[] } {
  const scopes: (string | undefined)[] = [];
  const coordinator: ThrottleCoordinator = {
    wait: async (_pool, scope?: ThrottleScope): Promise<void> => {
      scopes.push(scope?.ownerId);
    },
    raise: (): void => undefined,
  };
  return { coordinator, scopes };
}

/** Resolves the Teams connector the way the CLI and SDK do, over an empty Graph. */
function resolve_bound_connector(coordinator: ThrottleCoordinator): TeamsConnector {
  const container = new Container();
  const graph = stub_graph_client(() => ({ value: [] }));
  container.bind(GRAPH_CLIENT_TOKEN).toConstantValue(graph.client);
  container.bind(THROTTLE_COORDINATOR_TOKEN).toConstantValue(coordinator);
  // bind_s3_storage binds this in the CLI and SDK containers; the connector never reads it.
  container.bind(TENANT_CONTEXT_FACTORY_TOKEN).toConstantValue({});
  bind_teams(container);
  return container.get<TeamsConnector>(TEAMS_CONNECTOR_TOKEN);
}

describe('bound Teams connector throttle scope', () => {
  it('throttles team and channel calls per team, read from the ref, and list_teams per tenant', async () => {
    const { coordinator, scopes } = scope_recorder();
    const connector = resolve_bound_connector(coordinator);
    const team = { tenant_id: 'tenant-1', team_id: 'TEAM-A' };
    /** The distinct owner scopes the coordinator saw while `call` ran. */
    const scopes_of = async (call: () => Promise<unknown>): Promise<(string | undefined)[]> => {
      scopes.length = 0;
      await call();
      return [...new Set(scopes)];
    };

    expect(await scopes_of(() => connector.list_team_members(team))).toEqual(['team-a']);
    expect(
      await scopes_of(() => connector.list_channel_members({ ...team, channel_id: 'channel-1' })),
    ).toEqual(['team-a']);
    expect(await scopes_of(() => connector.list_teams('tenant-1'))).toEqual([undefined]);
  });
});
