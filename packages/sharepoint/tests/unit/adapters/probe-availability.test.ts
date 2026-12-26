import 'reflect-metadata';

import type { Client } from '@microsoft/microsoft-graph-client';
import { describe, expect, it } from 'vitest';
import { stub_graph_client } from '@wisecom/atlas-types/testing/graph-traffic/stub-graph-client';
import { GraphSharePointConnector } from '@/adapters/graph-sharepoint-connector.adapter';

// Issue #1161: the probe that tells one failing item from an outage is a single small read.
describe('GraphSharePointConnector.probe_availability', () => {
  it('sends one GET for the site', async () => {
    const graph = stub_graph_client(() => ({ id: 'x' }));

    await new GraphSharePointConnector(graph.client as unknown as Client).probe_availability({
      tenant_id: 't',
      owner_id: 's1',
    });

    expect(graph.calls.map((call) => call.url)).toEqual(['/sites/s1?$select=id']);
  });
});
