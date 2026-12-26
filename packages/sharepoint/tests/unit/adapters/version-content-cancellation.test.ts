import 'reflect-metadata';
import { getEventListeners } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Client, HTTPMessageHandler } from '@microsoft/microsoft-graph-client';
import { run_with_abort_signal } from '@wisecom/atlas-core/services/shared/graph-traffic/graph-request-context';
import { queued_graph_fetch } from '@wisecom/atlas-types/testing/graph-traffic/queued-graph-fetch';
import { stalled_binary_response } from '@wisecom/atlas-types/testing/graph-traffic/stalled-binary-response';
import { GraphSharePointConnector } from '@/adapters/graph-sharepoint-connector.adapter';

/**
 * Issue #1135: once a version's `/content` had answered its headers, Ctrl+C no longer reached it. A
 * stalled body ran until the drain timeout, or undici's 300 s when it was streamed. A real Graph
 * client runs over a stubbed transport.
 */
const FIRST_CHUNK = Buffer.from('first chunk');

let run: AbortController;
let cancelled: () => boolean;

beforeEach(() => {
  vi.useFakeTimers();
  run = new AbortController();
  const stalled = stalled_binary_response(FIRST_CHUNK);
  cancelled = stalled.cancelled;
  vi.stubGlobal('fetch', queued_graph_fetch(stalled.response).fetch);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

/** Runs `read` inside the run, cancels the run while the body is stalled, and returns its error. */
async function cancel_during(
  read: (connector: GraphSharePointConnector) => Promise<unknown>,
): Promise<unknown> {
  const client = Client.initWithMiddleware({ middleware: new HTTPMessageHandler() });
  const settled = vi.fn();
  run_with_abort_signal(run.signal, () => read(new GraphSharePointConnector(client))).then(
    settled,
    settled,
  );
  await vi.advanceTimersByTimeAsync(1_000);
  expect(settled).not.toHaveBeenCalled();

  run.abort(new Error('Ctrl+C'));
  await vi.advanceTimersByTimeAsync(0);

  expect(settled).toHaveBeenCalledOnce();
  return settled.mock.calls[0]?.[0];
}

describe('GraphSharePointConnector version content on a cancelled run (issue #1135)', () => {
  it('ends the body read of a buffered version at once', async () => {
    const err = await cancel_during((connector) =>
      connector.download_file_version('drive-1', 'item-1', '3.0', 1024 ** 3),
    );

    expect(err).toBe(run.signal.reason);
    expect(cancelled()).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    expect(getEventListeners(run.signal, 'abort')).toHaveLength(0);
  });

  it('ends the body read of a streamed version at once', async () => {
    const received: Uint8Array[] = [];

    const err = await cancel_during(async (connector) => {
      const chunks = await connector.stream_file_version('drive-1', 'item-1', '3.0');
      for await (const chunk of chunks) received.push(chunk);
    });

    expect(err).toHaveProperty('cause', run.signal.reason);
    expect(Buffer.concat(received)).toEqual(FIRST_CHUNK);
    expect(cancelled()).toBe(true);
    expect(getEventListeners(run.signal, 'abort')).toHaveLength(0);
  });

  it('closes a streamed version that was opened but not read yet', async () => {
    const client = Client.initWithMiddleware({ middleware: new HTTPMessageHandler() });
    await run_with_abort_signal(run.signal, () =>
      new GraphSharePointConnector(client).stream_file_version('drive-1', 'item-1', '3.0'),
    );

    run.abort(new Error('Ctrl+C'));
    await vi.advanceTimersByTimeAsync(0);

    expect(cancelled()).toBe(true);
  });
});
