import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { rethrow_if_teams_access_denied, with_graph_retry } from '@wisecom/atlas-m365-graph';
import { AuthError } from '@wisecom/atlas-types';
import {
  GraphOutageFault,
  RETRY_BUDGET_SPAN_MS,
} from '@wisecom/atlas-types/testing/graph-traffic/graph-outage-fault';
import { graph_error } from '@wisecom/atlas-types/testing/graph-traffic/stub-graph-client';
import { run_stopping_on_graph_outage } from '@wisecom/atlas-core/services/shared/graph-traffic/graph-outage-latch';
import { store_thread } from '@/services/backup/thread-store';
import { apply_root_changes, type RootApplyOutput } from './channel-root-applier-harness';
import {
  make_connector,
  make_scope,
  root_change,
  thread_entry,
} from './channel-backup-processor-harness';

vi.mock('@/services/backup/thread-store', () => ({
  store_thread: vi.fn(),
  mark_root_removed: vi.fn(),
}));

/**
 * Issue #1161: one thread whose replies Graph never serves ended the team's run. It is now a failed
 * root the next run retries, while the team still answers.
 */

/** Applies roots m1 to m3 in a run whose probe is `probe`; m2 fails through `serve_bad`. */
async function apply_with_bad_root(
  serve_bad: () => Promise<never>,
  probe: () => Promise<void>,
): Promise<RootApplyOutput | Error> {
  vi.mocked(store_thread).mockImplementation(async (_scope, _channel, _previous, root) =>
    root.id === 'm2'
      ? serve_bad()
      : { thread: thread_entry(root.id), warnings: [], stored: 1, deduped: 0 },
  );
  const changes = ['m1', 'm2', 'm3'].map((id) => root_change(id));
  const run = run_stopping_on_graph_outage(
    undefined,
    () =>
      apply_root_changes(
        make_scope(make_connector()),
        'channel-1',
        { changes, link: 'link-2', is_full: false },
        {},
        {},
        {},
      ),
    probe,
  ).catch((err: Error) => err);
  await vi.advanceTimersByTimeAsync(RETRY_BUDGET_SPAN_MS);
  return run;
}

async function refuse(): Promise<never> {
  const refusal = graph_error(403, 'Forbidden', 'Forbidden');
  rethrow_if_teams_access_denied(refusal);
  throw refusal;
}

describe('apply_root_tasks with one root Graph never serves', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('records a root that always answers 503 without spending an attempt', async () => {
    const graph = new GraphOutageFault();

    const out = await apply_with_bad_root(
      () => with_graph_retry(graph.send),
      async () => undefined,
    );

    expect(out).toMatchObject({
      failed_roots: { m2: { attempts: 0 } },
      errors: [expect.stringContaining('root m2')],
    });
    expect(Object.keys((out as RootApplyOutput).threads)).toEqual(['m1', 'm3']);
  });

  it('records a refused root and spends an attempt while the team is readable', async () => {
    const out = await apply_with_bad_root(refuse, async () => undefined);

    expect(out).toMatchObject({ failed_roots: { m2: { attempts: 1 } } });
    expect(Object.keys((out as RootApplyOutput).threads)).toEqual(['m1', 'm3']);
  });

  it('still stops on a missing grant when the team itself is refused', async () => {
    await expect(apply_with_bad_root(refuse, refuse)).resolves.toBeInstanceOf(AuthError);
  });
});
