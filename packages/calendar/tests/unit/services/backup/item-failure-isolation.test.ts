import 'reflect-metadata';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { with_graph_retry } from '@wisecom/atlas-m365-graph';
import { AuthError, GraphUnavailableError } from '@wisecom/atlas-types';
import {
  ATTEMPTS_PER_RETRY_CHAIN,
  GraphOutageFault,
  RETRY_BUDGET_SPAN_MS,
} from '@wisecom/atlas-types/testing/graph-traffic/graph-outage-fault';
import {
  calendar_event,
  delta_of,
} from '@wisecom/atlas-types/testing/calendar/stub-calendar-ports';
import { calendar_rig } from '@wisecom/atlas-types/testing/calendar/stub-calendar-rig';
import { MAILBOX } from '@wisecom/atlas-types/testing/calendar/stub-calendar-snapshots';
import { graph_error } from '@wisecom/atlas-types/testing/graph-traffic/stub-graph-client';
import { stub_owner_leases } from '@wisecom/atlas-types/testing/stub-owner-leases';

import { CALENDARS_READ, graph_call } from '@/adapters/graph-calendar-requests';
import { CalendarBackupService } from '@/services/backup/backup.service';

/** `Work` holds one series, whose master is read by id, between two plain events. */
function harness() {
  const h = calendar_rig(
    (s) =>
      new CalendarBackupService(
        s.tenant_factory,
        s.connector,
        s.manifests,
        s.cursors,
        stub_owner_leases().leases,
      ),
  );
  h.script.deltas['cal-default'] = delta_of('default-1', [calendar_event('e-default')]);
  h.script.deltas['cal-work'] = delta_of('work-1', [
    calendar_event('e-1'),
    calendar_event('e-series', { type: 'seriesMaster' }),
    calendar_event('e-2'),
  ]);
  return h;
}

/** Runs one backup while simulated time covers a retry budget. */
async function run_backup(h: ReturnType<typeof harness>): Promise<unknown> {
  const run = h.service.backup_calendar('tenant-1', MAILBOX).catch((err: unknown) => err);
  await vi.advanceTimersByTimeAsync(RETRY_BUDGET_SPAN_MS);
  return run;
}

const saved_event_ids = (h: ReturnType<typeof harness>): string[] =>
  (h.manifests.saved.at(-1)?.entries ?? []).map((entry) => entry.event_id).sort();

const refuse = (): Promise<never> =>
  graph_call(CALENDARS_READ, () => Promise.reject(graph_error(403, 'ErrorAccessDenied', 'No')));

// Issue #1161: one series master that always failed kept every other event out of the backup.
describe('a calendar backup with one event Graph never serves', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it.each([
    ['always answers 503', (fault: GraphOutageFault) => () => with_graph_retry(fault.send)],
    ['is refused with a missing-grant code', () => refuse],
  ])('names an event that %s, stores the rest, and keeps no link past it', async (_, serve) => {
    const h = harness();
    h.connector.probe_availability = vi.fn(async () => undefined);
    h.connector.fetch_series_master = serve(new GraphOutageFault());

    const outcome = await run_backup(h);

    expect(outcome).toMatchObject({
      summary: { errors: [expect.stringContaining('e-series')], healthy: false },
    });
    expect(saved_event_ids(h)).toEqual(['e-1', 'e-2', 'e-default']);
    expect(h.cursors.saved.at(-1)?.delta_link_by_calendar).toEqual({ 'cal-default': 'default-1' });
  });

  it('still ends the run on a missing grant when the calendar itself is refused', async () => {
    const h = harness();
    h.connector.probe_availability = refuse;
    h.connector.fetch_series_master = refuse;

    await expect(run_backup(h)).resolves.toBeInstanceOf(AuthError);
    expect(h.manifests.saved).toEqual([]);
  });

  it('still ends the run as an outage when the mailbox does not answer either', async () => {
    const h = harness();
    const graph = new GraphOutageFault();
    h.connector.probe_availability = () => with_graph_retry(graph.send);
    h.connector.fetch_series_master = () => with_graph_retry(graph.send);

    await expect(run_backup(h)).resolves.toBeInstanceOf(GraphUnavailableError);
    expect(graph.requests).toBe(ATTEMPTS_PER_RETRY_CHAIN + 1);
  });
});
