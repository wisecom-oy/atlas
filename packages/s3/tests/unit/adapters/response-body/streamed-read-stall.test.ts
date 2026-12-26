import { once } from 'node:events';
import type { Readable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { StorageUnavailableError } from '@wisecom/atlas-types';
import {
  drop_after_ten_bytes,
  drip_object,
  send_object,
  SHORT_IDLE_MS,
  stall_after_ten_bytes,
  start_scripted_s3,
  type ScriptedS3,
} from './scripted-s3-server.js';

// Issue #1236, streamed reads: only the time spent waiting for the backend counts, never the time
// the consumer takes over the bytes it has.

const LARGE_OBJECT = Buffer.alloc(8 * 1024 * 1024, 7);

let s3: ScriptedS3 | undefined;

afterEach(async () => {
  vi.useRealTimers();
  await s3?.close();
  s3 = undefined;
});

async function open(storage: ScriptedS3['storage']): Promise<Readable> {
  return (await storage.get_stream('object')) as Readable;
}

/** Reads to the end or the failure, pausing for `pause_ms` after the first chunk. */
async function consume(
  stream: Readable,
  pause_ms = 0,
): Promise<{ readonly bytes: number; readonly failure?: unknown }> {
  let bytes = 0;
  try {
    for await (const chunk of stream) {
      if (bytes === 0 && pause_ms > 0) await delay(pause_ms);
      bytes += (chunk as Buffer).length;
    }
    return { bytes };
  } catch (failure) {
    return { bytes, failure };
  }
}

describe('a streamed S3 read', () => {
  it('fails when the body stalls, closes the connection and is not sent again', async () => {
    s3 = await start_scripted_s3(stall_after_ten_bytes);

    const { bytes, failure } = await consume(await open(s3.storage));

    expect(bytes).toBe(10);
    expect(failure).toBeInstanceOf(StorageUnavailableError);
    expect(failure).toMatchObject({ attempts: 1, cause: { name: 'TimeoutError' } });
    await vi.waitFor(() => expect(s3?.sockets[0]?.destroyed).toBe(true));
    expect(s3.requests()).toBe(1);
  });

  it('fails when the connection breaks off, with the socket error as the cause', async () => {
    s3 = await start_scripted_s3(drop_after_ten_bytes);

    const { failure } = await consume(await open(s3.storage));

    expect(failure).toBeInstanceOf(StorageUnavailableError);
    expect(failure).toMatchObject({ attempts: 1, cause: { code: 'ECONNRESET' } });
    expect(s3.requests()).toBe(1);
  });

  it.each([
    ['without a checksum', {}],
    ['with a checksum', { 'x-amz-checksum-crc32': 'WRONG===' }],
  ])('waits for a consumer slower than the idle timeout, %s', async (_what, headers) => {
    s3 = await start_scripted_s3((res) => {
      for (const [name, value] of Object.entries(headers)) res.setHeader(name, value);
      send_object(res, LARGE_OBJECT);
    });

    const { bytes, failure } = await consume(await open(s3.storage), 4 * SHORT_IDLE_MS);

    expect(bytes).toBe(LARGE_OBJECT.length);
    if ('x-amz-checksum-crc32' in headers) expect(String(failure)).toContain('Checksum mismatch');
    else expect(failure).toBeUndefined();
  });

  it('waits for a slow consumer when the headers alone took most of the idle timeout', async () => {
    s3 = await start_scripted_s3((res) => {
      setTimeout(() => send_object(res, LARGE_OBJECT), SHORT_IDLE_MS / 2);
    });
    const stream = await open(s3.storage);
    await delay(2 * SHORT_IDLE_MS);

    expect(await consume(stream)).toEqual({ bytes: LARGE_OBJECT.length });
  });

  it('starts the clock again with every chunk', async () => {
    s3 = await start_scripted_s3((res) => drip_object(res, 12, SHORT_IDLE_MS / 4));

    expect(await consume(await open(s3.storage))).toEqual({ bytes: 12 });
  });

  it('counts bytes that arrived while the event loop was blocked', async () => {
    s3 = await start_scripted_s3((res) => {
      stall_after_ten_bytes(res);
      setTimeout(() => {
        res.end('y'.repeat(990));
        // The rest is on its way; the client's timer is overdue before it can read a byte of it.
        const blocked_until = performance.now() + 2 * SHORT_IDLE_MS;
        while (performance.now() < blocked_until) continue;
      }, SHORT_IDLE_MS / 4);
    });

    expect(await consume(await open(s3.storage))).toEqual({ bytes: 1_000 });
  });

  it('keeps a failure from before the first read for the reader', async () => {
    s3 = await start_scripted_s3(drop_after_ten_bytes);
    const stream = await open(s3.storage);
    await once(s3.sockets[0]!, 'close');
    await delay(20);

    const { failure } = await consume(stream);

    expect(failure).toBeInstanceOf(StorageUnavailableError);
  });

  it('leaves no timer and no connection when the consumer stops early', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    s3 = await start_scripted_s3(stall_after_ten_bytes);
    const stream = await open(s3.storage);
    await once(stream, 'readable');
    expect(vi.getTimerCount()).toBe(1);

    stream.destroy();
    await once(stream, 'close');

    expect(vi.getTimerCount()).toBe(0);
    await vi.waitFor(() => expect(s3?.sockets[0]?.destroyed).toBe(true));
  });

  it('leaves no timer after success and uses the connection again', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    s3 = await start_scripted_s3((res) => send_object(res, LARGE_OBJECT));

    for (let read = 0; read < 3; read++) {
      expect(await consume(await open(s3.storage))).toEqual({ bytes: LARGE_OBJECT.length });
      await delay(10);
    }

    expect(vi.getTimerCount()).toBe(0);
    expect(s3.sockets).toHaveLength(1);
  });
});
