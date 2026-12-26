import { getEventListeners } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { stalled_binary_response } from '@wisecom/atlas-types/testing/graph-traffic/stalled-binary-response';
import { binary_graph_response } from '@wisecom/atlas-types/testing/graph-traffic/queued-graph-fetch';
import {
  download_via_graph_content,
  resolve_download_url,
  type DriveDownloadItem,
  type DriveGraphClient,
} from '@/backup/download/graph-item-content';

// Only the retry wrapper is stubbed, so it cannot multiply call counts.
vi.mock('@wisecom/atlas-m365-graph', async (import_original) => {
  const actual = await import_original<Record<string, unknown>>();
  return { ...actual, with_graph_retry: (fn: () => unknown) => fn() };
});

const FRESH_URL = 'https://cdn.example.invalid/fresh';
const CONTENT_BODY = Buffer.from('graph-content');

interface GraphClientMock {
  client: DriveGraphClient;
  api: Mock;
  select: Mock;
}

function make_client(graph_item: Record<string, unknown>, body = CONTENT_BODY): GraphClientMock {
  const get = vi.fn().mockResolvedValue(graph_item);
  const get_stream = vi.fn(() => Promise.resolve(binary_graph_response(body)));
  const select = vi.fn(() => ({ get }));
  const api = vi.fn(() => ({
    select,
    get,
    responseType: () => ({ get: get_stream }),
    // The /content request is handed its abort signal before it is sent (issue #890).
    option() {
      return this;
    },
  }));
  return { client: { api } as unknown as DriveGraphClient, api, select };
}

function make_item(size_bytes = 0): DriveDownloadItem {
  return { drive_id: 'drive-1', item_id: 'item-1', file_name: 'file.bin', size_bytes };
}

describe('resolve_download_url', () => {
  it('returns the @microsoft.graph.downloadUrl value', async () => {
    const mock = make_client({ '@microsoft.graph.downloadUrl': FRESH_URL });

    await expect(resolve_download_url(mock.client, make_item())).resolves.toBe(FRESH_URL);
    expect(mock.api).toHaveBeenCalledWith('/drives/drive-1/items/item-1');
    expect(mock.select).toHaveBeenCalledWith('@microsoft.graph.downloadUrl');
  });

  it('returns undefined when Graph omits the property', async () => {
    const mock = make_client({});

    await expect(resolve_download_url(mock.client, make_item())).resolves.toBeUndefined();
  });
});

describe('download_via_graph_content', () => {
  it('requests /content and drains the stream', async () => {
    const mock = make_client({});

    await expect(download_via_graph_content(mock.client, make_item())).resolves.toEqual(
      CONTENT_BODY,
    );
    expect(mock.api).toHaveBeenCalledWith('/drives/drive-1/items/item-1/content');
  });

  it('refuses a drained body that is not the recorded length (issue #368)', async () => {
    const mock = make_client({}, Buffer.from('<html>error page</html>'));

    await expect(download_via_graph_content(mock.client, make_item(4096))).rejects.toThrow(
      /expected 4096/,
    );
  });
});

describe('download_via_graph_content on a cancelled run (issue #1135)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  /** A client whose `/content` answers its headers and one chunk, then stalls. */
  function stalled_client(): { client: DriveGraphClient; cancelled: () => boolean } {
    const { response, cancelled } = stalled_binary_response(CONTENT_BODY);
    const request = { option: () => request, responseType: () => ({ get: async () => response }) };
    return { client: { api: () => request } as unknown as DriveGraphClient, cancelled };
  }

  it('ends a stalled body read at once, closes it and leaves nothing armed', async () => {
    const { client, cancelled } = stalled_client();
    const run = new AbortController();
    const stop = new Error('Ctrl+C');
    const settled = vi.fn();
    const download = download_via_graph_content(client, make_item(1024 ** 3), run.signal);
    download.then(settled, settled);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(settled).not.toHaveBeenCalled();

    run.abort(stop);
    await vi.advanceTimersByTimeAsync(0);

    expect(settled).toHaveBeenCalledExactlyOnceWith(stop);
    expect(cancelled()).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    expect(getEventListeners(run.signal, 'abort')).toHaveLength(0);
  });

  it('leaves no listener on the run after a download that finished', async () => {
    const run = new AbortController();

    await download_via_graph_content(make_client({}).client, make_item(), run.signal);

    expect(getEventListeners(run.signal, 'abort')).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);
  });
});
