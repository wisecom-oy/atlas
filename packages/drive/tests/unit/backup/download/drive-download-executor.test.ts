import { binary_graph_response } from '@wisecom/atlas-types/testing/graph-traffic/queued-graph-fetch';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { classify_download_failure, DownloadRefusedError } from '@wisecom/atlas-m365-graph';
import type { CdnChunkDownloader } from '@/backup/download/cdn-chunk-download';
import { CdnHttpError } from '@/backup/download/cdn-chunk-errors';
import {
  create_drive_download_executor,
  is_expired_url_error,
  type DriveDownloadBinding,
} from '@/backup/download/drive-download-executor';
import type { DriveDownloadItem, DriveGraphClient } from '@/backup/download/graph-item-content';

vi.mock('@wisecom/atlas-m365-graph', async (import_original) => {
  const actual = await import_original<Record<string, unknown>>();
  return { ...actual, with_graph_retry: (fn: () => unknown) => fn() };
});

vi.mock('@wisecom/atlas-core/utils/logger', () => ({
  logger: { warn: vi.fn(), debug: vi.fn(), info: vi.fn(), error: vi.fn() },
}));

const STALE_URL = 'https://cdn.example.invalid/stale';
const FRESH_URL = 'https://cdn.example.invalid/fresh';
const BODY = Buffer.from('file-body');

const CHUNK_DOWNLOADER: CdnChunkDownloader = {
  fetch_file_chunks: vi.fn(),
  download_file_chunked: vi.fn(),
};

const BINDINGS: readonly [string, DriveDownloadBinding][] = [
  [
    'OneDrive',
    {
      workload: 'onedrive',
      read_permissions: ['Files.Read.All', 'Sites.Read.All'],
      chunk_downloader: CHUNK_DOWNLOADER,
    },
  ],
  [
    'SharePoint',
    {
      workload: 'sharepoint',
      read_permissions: ['Sites.Read.All'],
      chunk_downloader: CHUNK_DOWNLOADER,
    },
  ],
];

function respond(status: number): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers(),
    arrayBuffer: () =>
      Promise.resolve(BODY.buffer.slice(BODY.byteOffset, BODY.byteOffset + BODY.byteLength)),
  } as unknown as Response;
}

function make_client(
  content: () => Response = () => binary_graph_response(BODY),
  graph_item: () => Promise<unknown> = () =>
    Promise.resolve({ '@microsoft.graph.downloadUrl': FRESH_URL }),
): {
  client: DriveGraphClient;
  get_stream: Mock;
} {
  const get = vi.fn(graph_item);
  const get_stream = vi.fn(() => Promise.resolve(content()));
  const api = vi.fn(() => ({
    select: () => ({ get }),
    get,
    responseType: () => ({ get: get_stream }),
    // The /content request is handed its abort signal before it is sent (issue #890).
    option() {
      return this;
    },
  }));
  return { client: { api } as unknown as DriveGraphClient, get_stream };
}

const ITEM: DriveDownloadItem = {
  drive_id: 'drive-1',
  item_id: 'item-1',
  file_name: 'file.bin',
  size_bytes: BODY.length,
  download_url: STALE_URL,
};

describe.each(BINDINGS)('shared download executor bound to %s', (label, binding) => {
  const executor = create_drive_download_executor(binding);
  let fetch_mock: Mock;

  beforeEach(() => {
    fetch_mock = vi.fn();
    vi.stubGlobal('fetch', fetch_mock);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('re-resolves a stale URL and downloads from the fresh one', async () => {
    fetch_mock.mockResolvedValueOnce(respond(403)).mockResolvedValueOnce(respond(200));

    await expect(executor.download_with_fallback(make_client().client, ITEM)).resolves.toEqual(
      BODY,
    );
    expect(fetch_mock).toHaveBeenNthCalledWith(2, FRESH_URL, expect.anything());
  });

  // Issue #718: the re-resolve of a large file's URL gets the same 403 handling as a download (#246).
  it('classifies a Graph 403 from the re-resolve as a refusal or a missing grant', async () => {
    const refusal = Object.assign(new Error('Forbidden'), {
      statusCode: 403,
      code: 'malwareDetected',
    });
    const refused = await executor
      .resolve_download_url(make_client(undefined, () => Promise.reject(refusal)).client, ITEM)
      .catch((err: unknown) => err);
    expect(refused).toBeInstanceOf(DownloadRefusedError);

    const denied = Object.assign(new Error('Forbidden'), { statusCode: 403, code: 'accessDenied' });
    await expect(
      executor.resolve_download_url(
        make_client(undefined, () => Promise.reject(denied)).client,
        ITEM,
      ),
    ).rejects.toThrow(
      `Microsoft Graph returned HTTP 403 accessDenied downloading ${ITEM.file_name}`,
    );
  });

  it('returns the fresh URL from the re-resolve', async () => {
    await expect(executor.resolve_download_url(make_client().client, ITEM)).resolves.toBe(
      FRESH_URL,
    );
  });

  it('names the workload, the Graph answer and the permissions on a missing grant', async () => {
    const denied = { statusCode: 403, code: 'accessDenied' };
    await expect(
      executor.rethrow_if_access_denied(make_client().client, denied, { label: 'site s-1' }),
    ).rejects.toThrow(
      `Microsoft Graph returned HTTP 403 accessDenied for site s-1. The app registration needs ` +
        `the ${label} application permissions ${binding.read_permissions.join(', ')} with ` +
        'admin consent.',
    );
  });

  // Issue #676: an errored /content drain must not leave its drain timer behind.
  it('leaves no timer behind when the /content stream errors', async () => {
    vi.useFakeTimers();
    // A 404 from the URL falls back to /content; a 5xx would not (issue #885).
    fetch_mock.mockResolvedValue(respond(404));
    // Errors on the first read, so the failure lands inside the drain.
    const content = (): Response =>
      new Response(
        new ReadableStream<Uint8Array>({
          pull: (controller) => controller.error(new Error('stream reset')),
        }),
      );

    const outcome = await executor
      .download_with_fallback(make_client(content).client, ITEM)
      .catch((err: unknown) => err);

    expect(outcome).toEqual(new Error('stream reset'));
    expect(vi.getTimerCount()).toBe(0);
  });

  // CodeRabbit on #677: a cancellation during the refreshed download, or during its 429 wait, was
  // logged as a failed retry and the run went on to start the /content transfer.
  it('stops instead of falling back when cancelled during the refreshed 429 wait', async () => {
    const cancel = new AbortController();
    const throttled = { ...respond(429), headers: new Headers({ 'Retry-After': '3600' }) };
    fetch_mock.mockResolvedValueOnce(respond(403)).mockResolvedValueOnce(throttled);
    const mock = make_client();

    const outcome = executor
      .download_with_fallback(mock.client, ITEM, cancel.signal)
      .catch((err: unknown) => err);
    await vi.waitFor(() => expect(fetch_mock).toHaveBeenCalledTimes(2));
    cancel.abort(new Error('cancelled'));

    expect(await outcome).toEqual(new Error('cancelled'));
    expect(mock.get_stream).not.toHaveBeenCalled();
  });

  it('stops instead of falling back when cancelled while the URL is re-resolved', async () => {
    const cancel = new AbortController();
    fetch_mock.mockResolvedValueOnce(respond(403));
    // The re-resolve returns no URL, after the run was cancelled under it.
    const mock = make_client(undefined, () => {
      cancel.abort(new Error('cancelled'));
      return Promise.resolve({});
    });

    const outcome = await executor
      .download_with_fallback(mock.client, ITEM, cancel.signal)
      .catch((err: unknown) => err);

    expect(outcome).toEqual(new Error('cancelled'));
    expect(mock.get_stream).not.toHaveBeenCalled();
  });
});

describe('is_expired_url_error', () => {
  it.each([401, 403])('treats CdnHttpError %i as an expired URL', (status) => {
    expect(is_expired_url_error(new CdnHttpError('denied', status))).toBe(true);
  });

  it.each([404, 429, 500])('does not treat CdnHttpError %i as an expired URL', (status) => {
    expect(is_expired_url_error(new CdnHttpError('other', status))).toBe(false);
  });

  // A Graph 401 is a credential problem and a Graph 403 a missing grant or a refusal (#246).
  it.each([401, 403])('does not treat a Graph error with statusCode %i as expired', (status) => {
    expect(is_expired_url_error({ statusCode: status })).toBe(false);
  });

  it('classifies a Graph 401 separately from a Graph 403', () => {
    expect(classify_download_failure({ statusCode: 401 })).toBe('unauthorized');
    expect(classify_download_failure({ statusCode: 403, code: 'accessDenied' })).toBe(
      'missing_permission',
    );
    expect(classify_download_failure({ statusCode: 403, code: 'malwareDetected' })).toBe(
      'service_refused',
    );
    expect(classify_download_failure({ statusCode: 403, code: 'notAllowed' })).toBe(
      'unrecognised_refusal',
    );
  });

  // `message` can change at any time; only the status and code are read (#246).
  it.each(['Forbidden', 'Unauthorized'])('ignores a message-only error containing %s', (word) => {
    expect(is_expired_url_error(new Error(`S3 GetObject failed: ${word}`))).toBe(false);
  });

  it.each([undefined, null, 0, 'plain string'])('classifies %s without crashing', (value) => {
    expect(is_expired_url_error(value)).toBe(false);
  });
});
