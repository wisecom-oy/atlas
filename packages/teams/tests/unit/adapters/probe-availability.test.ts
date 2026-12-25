import 'reflect-metadata';

import type { Client } from '@microsoft/microsoft-graph-client';
import { describe, expect, it } from 'vitest';
import { stub_graph_client } from '@wisecom/atlas-types/testing/graph-traffic/stub-graph-client';
import { GraphTeamsConnector } from '@/adapters/graph-teams-connector.adapter';

// Issue #1161: the probe that tells one failing item from an outage is a single small read.
describe('GraphTeamsConnector.probe_availability', () => {
  it('sends one GET for the team', async () => {
    const graph = stub_graph_client(() => ({ id: 'x' }));

    await new GraphTeamsConnector(graph.client as unknown as Client).probe_availability({
      tenant_id: 't',
      team_id: 'team-1',
    });

    expect(graph.calls.map((call) => call.url)).toEqual(['/teams/team-1?$select=id']);
  });
});
