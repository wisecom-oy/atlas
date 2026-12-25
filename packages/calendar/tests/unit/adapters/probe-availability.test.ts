import 'reflect-metadata';

import type { Client } from '@microsoft/microsoft-graph-client';
import { describe, expect, it } from 'vitest';
import { stub_graph_client } from '@wisecom/atlas-types/testing/graph-traffic/stub-graph-client';
import { GraphCalendarConnector } from '@/adapters/graph-calendar-connector.adapter';

// Issue #1161: the probe that tells one failing item from an outage is a single small read.
describe('GraphCalendarConnector.probe_availability', () => {
  it('sends one GET for the default calendar', async () => {
    const graph = stub_graph_client(() => ({ id: 'x' }));

    await new GraphCalendarConnector(graph.client as unknown as Client).probe_availability({
      tenant_id: 't',
      mailbox_id: 'u1',
    });

    expect(graph.calls.map((call) => call.url)).toEqual(['/users/u1/calendar?$select=id']);
  });
});
