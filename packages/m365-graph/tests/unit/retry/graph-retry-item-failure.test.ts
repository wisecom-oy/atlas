import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GraphUnavailableError } from '@wisecom/atlas-types';
import {
  ATTEMPTS_PER_RETRY_CHAIN,
  GraphOutageFault,
  RETRY_BUDGET_SPAN_MS,
} from '@wisecom/atlas-types/testing/graph-traffic/graph-outage-fault';
import {
  is_graph_outage,
  run_stopping_on_graph_outage,
} from '@wisecom/atlas-core/services/shared/graph-traffic/graph-outage-latch';
import { is_transient_error, with_graph_retry } from '@/retry/graph-request-error-handler';

/**
 * Issue #1161: a call that spends its budget while Graph answers a probe fails its own item, and
 * only an unanswered probe ends the run as an outage (#881).
 */

const EARLY_ATTEMPTS = 5;
const MINUTE_MS = 60_000;

/** Settles `promise` while simulated time runs long enough for `budgets` whole retry budgets. */
async function settle<T>(promise: Promise<T>, budgets = 1): Promise<T> {
  await vi.advanceTimersByTimeAsync(budgets * RETRY_BUDGET_SPAN_MS);
  return promise;
}

/** Runs one failing call per fault in turn and returns what each one threw. */
async function fail_in_turn(faults: readonly GraphOutageFault[]): Promise<unknown[]> {
  const failures: unknown[] = [];
  for (const fault of faults) {
    failures.push(await with_graph_retry(fault.send).catch((err: unknown) => err));
  }
  return failures;
}

describe('with_graph_retry in a run that can probe Graph', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('fails only the item when Graph answers the probe', async () => {
    const item = new GraphOutageFault();
    const probe = vi.fn(async () => 'answered');
    const read = vi.fn(async () => 'next item');
    let failure: unknown;

    const run = run_stopping_on_graph_outage(
      undefined,
      async () => {
        failure = await with_graph_retry(item.send).catch((err: unknown) => err);
        return with_graph_retry(read);
      },
      probe,
    );

    await expect(settle(run)).resolves.toBe('next item');
    expect(probe).toHaveBeenCalledTimes(1);
    expect(item.requests).toBe(ATTEMPTS_PER_RETRY_CHAIN);
    expect(failure).toBeInstanceOf(GraphUnavailableError);
    expect(failure).toMatchObject({ code: 'ATLAS_GRAPH_UNAVAILABLE', status_code: 503 });
    expect(is_graph_outage(failure)).toBe(false);
    expect(is_transient_error(failure)).toBe(false);
  });

  it('counts any answer but a transient one as Graph being there', async () => {
    const item = new GraphOutageFault();
    const run = run_stopping_on_graph_outage(
      undefined,
      () => fail_in_turn([item]),
      () =>
        with_graph_retry(async () => {
          throw Object.assign(new Error('gone'), { statusCode: 404, code: 'ErrorItemNotFound' });
        }),
    );

    expect(is_graph_outage((await settle(run))[0])).toBe(false);
  });

  it('costs a real outage one budget and one probe request', async () => {
    const graph = new GraphOutageFault();
    const probes = new GraphOutageFault();

    const run = run_stopping_on_graph_outage(
      undefined,
      () => fail_in_turn([graph, graph, graph]),
      () => with_graph_retry(probes.send),
    );
    const failure = await settle(run.catch((err: unknown) => err));

    expect(failure).toBeInstanceOf(GraphUnavailableError);
    expect(graph.requests).toBe(ATTEMPTS_PER_RETRY_CHAIN);
    expect(probes.requests).toBe(1);
  });

  it('gives up on a probe that hangs instead of waiting out a request timeout', async () => {
    const graph = new GraphOutageFault();
    const run = run_stopping_on_graph_outage(
      undefined,
      async () => {
        await fail_in_turn([graph]);
        return Date.now();
      },
      () => with_graph_retry(() => new Promise<never>(() => undefined)),
    );

    await expect(settle(run.catch((err: unknown) => err))).resolves.toBeInstanceOf(
      GraphUnavailableError,
    );
  });

  it('probes early once an item has failed, so later bad items do not each cost a budget', async () => {
    const items = Array.from({ length: 10 }, () => new GraphOutageFault());
    const probe = vi.fn(async () => 'answered');
    let finished_after = 0;
    const started_at = Date.now();

    const run = run_stopping_on_graph_outage(
      undefined,
      async () => {
        const failures = await fail_in_turn(items);
        finished_after = Date.now() - started_at;
        return failures;
      },
      probe,
    );
    const failures = await settle(run, 2);

    expect(failures.some(is_graph_outage)).toBe(false);
    expect(items[0]?.requests).toBe(ATTEMPTS_PER_RETRY_CHAIN);
    for (const item of items.slice(1)) expect(item.requests).toBe(EARLY_ATTEMPTS);
    expect(probe).toHaveBeenCalledTimes(items.length);
    expect(finished_after).toBeLessThan(30 * MINUTE_MS);
  });

  it('ends the run as an outage once failing items have cost it a second budget', async () => {
    const items = Array.from({ length: 200 }, () => new GraphOutageFault());
    let stopped_after = 0;
    const started_at = Date.now();

    const run = run_stopping_on_graph_outage(
      undefined,
      async () => {
        const failures = await fail_in_turn(items);
        stopped_after = Date.now() - started_at;
        return failures;
      },
      async () => 'answered',
    );
    const failure = await settle(
      run.catch((err: unknown) => err),
      3,
    );

    expect(failure).toBeInstanceOf(GraphUnavailableError);
    expect(items.at(-1)?.requests).toBe(0);
    expect(stopped_after).toBeLessThan(50 * MINUTE_MS);
  });

  it('charges items that failed side by side once', async () => {
    const items = Array.from({ length: 8 }, () => new GraphOutageFault());

    const run = run_stopping_on_graph_outage(
      undefined,
      () => Promise.all(items.map(async (item) => (await fail_in_turn([item]))[0])),
      async () => 'answered',
    );

    expect((await settle(run)).some(is_graph_outage)).toBe(false);
  });

  it('keeps a throttled budget a run-wide stop', async () => {
    const probe = vi.fn(async () => 'answered');
    const run = run_stopping_on_graph_outage(
      undefined,
      () =>
        with_graph_retry(async () => {
          throw Object.assign(new Error(''), { statusCode: 429 });
        }).catch(() => 'swallowed'),
      probe,
    );

    await expect(settle(run.catch((err: unknown) => err))).resolves.toMatchObject({
      code: 'ATLAS_THROTTLED',
    });
    expect(probe).not.toHaveBeenCalled();
  });
});
