import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { create_cdn_chunk_downloader } from '@/backup/download/cdn-chunk-download';
import { CHUNK_SIZE_BYTES, compute_chunk_timeout_ms } from '@/backup/download/cdn-chunk-request';

const { download_file_chunked } = create_cdn_chunk_downloader('sharepoint');

/** A 200 carrying the whole file, readable both buffered and as a stream. */
function range_response_whole(body: Buffer): Response {
  return {
    status: 200,
    ok: true,
    headers: { get: (): string | null => null },
    body: {
      cancel: (): Promise<void> => Promise.resolve(),
      async *[Symbol.asyncIterator](): AsyncGenerator<Uint8Array> {
        yield new Uint8Array(body);
      },
    },
  } as unknown as Response;
}

/**
 * Issue #198: the abort timer is meant to scale with the 4 MiB chunk being
 * fetched, with a 30 second floor. The call site substituted the whole file size
 * for every non-final chunk, so a stalled CDN connection on a 1 GB file held the
 * backup for ~68 minutes instead of ~30 seconds before aborting and retrying.
 *
 * The armed delay is the observable under test, so these capture what the code
 * hands to setTimeout rather than waiting out real time.
 */
const FLOOR_MS = 30_000;

function capture_armed_delays(): number[] {
  const delays: number[] = [];
  const real_set_timeout = globalThis.setTimeout;
  globalThis.setTimeout = ((fn: () => void, ms?: number) => {
    delays.push(ms ?? 0);
    return real_set_timeout(fn, ms);
  }) as typeof globalThis.setTimeout;
  return delays;
}

describe('chunk download abort timeout', () => {
  let real_set_timeout: typeof globalThis.setTimeout;
  let fetch_mock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    real_set_timeout = globalThis.setTimeout;
    fetch_mock = vi.fn();
    vi.stubGlobal('fetch', fetch_mock);
  });

  afterEach(() => {
    globalThis.setTimeout = real_set_timeout;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  /** A 206 answering exactly the requested range. */
  function range_response(range_start: number, range_end: number): Response {
    const body = Buffer.alloc(range_end - range_start + 1, 1);
    const content_range = `bytes ${range_start}-${range_end}/*`;
    return {
      status: 206,
      headers: {
        get: (name: string): string | null =>
          name.toLowerCase() === 'content-range' ? content_range : null,
      },
      arrayBuffer: () => Promise.resolve(body.buffer.slice(0, body.length)),
    } as unknown as Response;
  }

  it('arms the floor for every chunk of a 100 MB file, not the whole-file value', async () => {
    const total = 100 * 1024 * 1024;
    fetch_mock.mockImplementation((_url: string, init: { headers: { Range: string } }) => {
      const [, start, end] = /bytes=(\d+)-(\d+)/.exec(init.headers.Range)!;
      return Promise.resolve(range_response(Number(start), Number(end)));
    });

    const delays = capture_armed_delays();
    await download_file_chunked('https://cdn.test/file', total, 'item-1');

    expect(delays[0]).toBe(FLOOR_MS);
    // The pre-fix value, kept explicit so the regression is unmistakable.
    expect(delays[0]).not.toBe(Math.ceil(total / 256));
    // Not just the first: every non-final chunk had the defect.
    expect(delays).toHaveLength(Math.ceil(total / CHUNK_SIZE_BYTES));
    expect(Math.max(...delays)).toBe(FLOOR_MS);
  });

  it('aborts a hung chunk at the floor rather than the whole-file value', async () => {
    const total = 1024 * 1024 * 1024;
    let aborted_after: number | undefined;

    fetch_mock.mockImplementation((_url: string, init: { signal: AbortSignal }) => {
      const { promise, reject } = Promise.withResolvers<Response>();
      const armed_at = Date.now();
      init.signal.addEventListener('abort', () => {
        aborted_after = Date.now() - armed_at;
        reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
      });
      return promise;
    });

    vi.useFakeTimers();
    try {
      const promise = download_file_chunked('https://cdn.test/file', total, 'item-1').catch(
        (e: unknown) => e,
      );
      // One tick past the floor is enough; the pre-fix budget was 4194304 ms.
      await vi.advanceTimersByTimeAsync(FLOOR_MS + 1_000);
      expect(aborted_after).toBeLessThanOrEqual(FLOOR_MS + 1_000);
      await vi.advanceTimersByTimeAsync(60 * 60_000);
      await promise;
    } finally {
      vi.useRealTimers();
    }
  });

  it('arms exactly the floor for a file of one chunk or less', async () => {
    const total = 1024 * 1024;
    fetch_mock.mockResolvedValue(range_response(0, total - 1));

    const delays = capture_armed_delays();
    await download_file_chunked('https://cdn.test/file', total, 'item-1');

    expect(delays).toEqual([FLOOR_MS]);
  });

  it('sizes the trailing partial chunk from its own byte count', async () => {
    // 12.5 MB: three full 4 MiB chunks plus a 512 KiB tail.
    const total = 3 * CHUNK_SIZE_BYTES + 512 * 1024;
    fetch_mock.mockImplementation((_url: string, init: { headers: { Range: string } }) => {
      const [, start, end] = /bytes=(\d+)-(\d+)/.exec(init.headers.Range)!;
      return Promise.resolve(range_response(Number(start), Number(end)));
    });

    const delays = capture_armed_delays();
    await download_file_chunked('https://cdn.test/file', total, 'item-1');

    expect(delays).toHaveLength(4);
    expect(delays[3]).toBe(compute_chunk_timeout_ms(512 * 1024));
    expect(delays[3]).toBe(FLOOR_MS);
  });

  it('drains a CDN that ignores Range under a per-read stall budget, not a whole-file one', async () => {
    // A 200 on a multi-chunk file switches to one streamed download (issue #301). Its timer is a
    // stall budget reset on every read, so a slow but moving body is never cut off and no read
    // gets the whole file's ceil(total / 256) ms.
    const total = 12 * 1024 * 1024;
    fetch_mock.mockResolvedValue(range_response_whole(Buffer.alloc(total, 7)));

    const delays = capture_armed_delays();
    const body = await download_file_chunked('https://cdn.test/file', total, 'item-1');

    expect(body.length).toBe(total);
    expect(fetch_mock).toHaveBeenCalledTimes(2);
    expect(delays).not.toContain(compute_chunk_timeout_ms(total));
    expect(Math.max(...delays)).toBe(FLOOR_MS);
  });
});
