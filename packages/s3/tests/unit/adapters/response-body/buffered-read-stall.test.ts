import type { ServerResponse } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { ListObjectsV2Command } from '@aws-sdk/client-s3';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_S3_TRANSPORT } from '@wisecom/atlas-core';
import { StorageUnavailableError, type StorageRequestEvent } from '@wisecom/atlas-types';
import { put_with_checked_condition } from '@/adapters/conditional-writes/checked-conditional-put';
import { KeyedWriteSerializer } from '@/adapters/conditional-writes/keyed-write-serializer';
import { observe_storage_requests } from '@/adapters/request-observation/s3-request-observer';
import {
  drip_object,
  drop_after_ten_bytes,
  send_object,
  SHORT_IDLE_MS,
  SHORT_TRANSPORT,
  stall_after_ten_bytes,
  start_scripted_s3,
  type ScriptedS3,
} from './scripted-s3-server.js';

// Issue #1236: the SDK's idle timeout ends with the response headers, so a body that stalled held a
// run forever. Loopback sockets and the real SDK; nothing leaves the machine.

let s3: ScriptedS3 | undefined;

afterEach(async () => {
  vi.useRealTimers();
  await s3?.close();
  s3 = undefined;
});

const rejection_of = (promise: Promise<unknown>): Promise<unknown> =>
  promise.then(
    () => undefined,
    (err: unknown) => err,
  );

describe('a buffered S3 read whose body stalls', () => {
  it('fails after the default idle timeout on every attempt, headers sent at once', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    s3 = await start_scripted_s3(stall_after_ten_bytes, DEFAULT_S3_TRANSPORT);
    let failure: unknown;
    void s3.storage.get('object').catch((err: unknown) => (failure = err));

    // Default settings: 5 minutes. Each round is 1 minute, and leaves the sockets time to be read.
    for (let round = 0; round < 60 && failure === undefined; round++) {
      await delay(10);
      await vi.advanceTimersByTimeAsync(60_000);
    }

    expect(failure).toBeInstanceOf(StorageUnavailableError);
    expect(failure).toMatchObject({ attempts: 3, cause: { name: 'TimeoutError' } });
    expect(s3.requests()).toBe(3);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('waits one idle timeout per attempt and reports the attempts and the cause', async () => {
    s3 = await start_scripted_s3(stall_after_ten_bytes);
    const started = performance.now();

    const failure = await rejection_of(s3.storage.get('object'));

    expect(failure).toBeInstanceOf(StorageUnavailableError);
    expect((failure as Error).message).toBe(
      'S3 GetObject got no complete answer from the storage endpoint after 2 attempt(s): ' +
        `the response body stalled: no byte arrived for ${SHORT_IDLE_MS} ms`,
    );
    expect(performance.now() - started).toBeGreaterThanOrEqual(2 * SHORT_IDLE_MS - 20);
    expect(s3.requests()).toBe(2);
  });

  it.each([
    ['stalls', stall_after_ten_bytes],
    ['breaks off', drop_after_ten_bytes],
  ])('returns the object when the next attempt completes after a body %s', async (_what, fail) => {
    s3 = await start_scripted_s3((res, n) => (n === 1 ? fail(res) : send_object(res, 'whole')));

    expect((await s3.storage.get('object')).toString()).toBe('whole');

    expect(s3.requests()).toBe(2);
    // The broken connection is closed, not handed to the next request.
    expect(s3.sockets).toHaveLength(2);
    await vi.waitFor(() => expect(s3?.sockets[0]?.destroyed).toBe(true));
    expect(s3.sockets[1]?.destroyed).toBe(false);
  });

  it('spends one budget on failures before and after the headers', async () => {
    s3 = await start_scripted_s3(
      (res, n) => (n === 2 ? res.writeHead(503).end() : drop_after_ten_bytes(res)),
      { ...SHORT_TRANSPORT, max_attempts: 3 },
    );

    const failure = await rejection_of(s3.storage.get('object'));

    expect(failure).toMatchObject({ code: 'ATLAS_STORAGE_UNAVAILABLE', attempts: 3 });
    expect(s3.requests()).toBe(3);
  });

  it('returns the newer object whole, with its own ETag, when it was replaced in between', async () => {
    s3 = await start_scripted_s3((res, n) =>
      n === 1 ? drop_after_ten_bytes(res) : send_object(res, 'replacement', 'new'),
    );

    const read = await s3.storage.get_with_etag('object');

    expect(read).toEqual({ data: Buffer.from('replacement'), etag: '"new"' });
  });

  it('asks for the same version again when a version read breaks off', async () => {
    const versions: (string | null)[] = [];
    s3 = await start_scripted_s3((res, n, req) => {
      versions.push(new URL(req.url ?? '', 'http://localhost').searchParams.get('versionId'));
      if (n === 1) drop_after_ten_bytes(res);
      else send_object(res, 'whole');
    });

    await s3.storage.get_version('object', 'version-1');

    expect(versions).toEqual(['version-1', 'version-1']);
  });

  it('does not repeat a read whose bytes do not match the stored checksum', async () => {
    s3 = await start_scripted_s3((res) => {
      res.setHeader('x-amz-checksum-crc32', 'AAAAAA==');
      send_object(res, 'altered');
    });

    await expect(s3.storage.get('object')).rejects.toThrow('Checksum mismatch');

    expect(s3.requests()).toBe(1);
  });
});

describe('a slow or unbounded S3 read', () => {
  it('finishes a download longer than the idle timeout while bytes keep arriving', async () => {
    s3 = await start_scripted_s3((res) => drip_object(res, 12, SHORT_IDLE_MS / 4));
    const started = performance.now();

    expect((await s3.storage.get('object')).toString()).toBe('x'.repeat(12));

    expect(performance.now() - started).toBeGreaterThan(2 * SHORT_IDLE_MS);
    expect(s3.requests()).toBe(1);
  });

  it('sets no timer on the body with an idle timeout of 0', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const answered = Promise.withResolvers<ServerResponse>();
    s3 = await start_scripted_s3(
      (res) => {
        stall_after_ten_bytes(res);
        answered.resolve(res);
      },
      { ...SHORT_TRANSPORT, idle_timeout_ms: 0 },
    );
    const read = s3.storage.get('object');
    const res = await answered.promise;
    // The SDK holds timers of its own until the headers arrive.
    while (vi.getTimerCount() > 0) await delay(5);

    await vi.advanceTimersByTimeAsync(24 * 3_600_000);
    await delay(50);
    res.end('y'.repeat(990));

    expect(await read).toHaveLength(1_000);
    expect(s3.requests()).toBe(1);
  });
});

describe('the other S3 bodies', () => {
  it('bounds a listing that stalls and retries it', async () => {
    s3 = await start_scripted_s3((res, n) => {
      if (n === 1) return stall_after_ten_bytes(res);
      send_object(res, '<ListBucketResult><Contents><Key>a</Key></Contents></ListBucketResult>');
    });

    expect(await s3.storage.list('')).toEqual(['a']);
    expect(s3.requests()).toBe(2);
  });

  it('reports a listing that stalls every time as unavailable storage', async () => {
    s3 = await start_scripted_s3(stall_after_ten_bytes);

    const failure = await rejection_of(s3.storage.list(''));

    expect(failure).toBeInstanceOf(StorageUnavailableError);
    expect(failure).toMatchObject({ attempts: 2, cause: { name: 'TimeoutError' } });
  });

  it('does not send a request again after the caller aborted it in its body', async () => {
    s3 = await start_scripted_s3(stall_after_ten_bytes);
    const controller = new AbortController();
    const sent = s3.client.send(new ListObjectsV2Command({ Bucket: 'atlas-test' }), {
      abortSignal: controller.signal,
    });
    void delay(100).then(() => controller.abort());

    expect(await rejection_of(sent)).toMatchObject({ name: 'AbortError' });
    expect(s3.requests()).toBe(1);
  });

  it('retries the read-back of a write whose backend reports no ETag', async () => {
    let gets = 0;
    s3 = await start_scripted_s3((res, _n, req) => {
      if (req.method !== 'GET') return res.writeHead(req.method === 'HEAD' ? 404 : 200).end();
      if (++gets === 1) return stall_after_ten_bytes(res);
      send_object(res, 'data');
    });

    await put_with_checked_condition(
      s3.client,
      'atlas-test',
      { key: 'object', data: Buffer.from('data'), if_none_match: true },
      new KeyedWriteSerializer(),
    );

    expect(gets).toBe(2);
  });
});

describe('storage request events of a read that broke in its body', () => {
  it('reports one event with both attempts, the backoff and the bytes once', async () => {
    s3 = await start_scripted_s3((res, n) =>
      n === 1 ? stall_after_ten_bytes(res) : send_object(res, 'whole'),
    );
    const events: StorageRequestEvent[] = [];
    observe_storage_requests(s3.client, (event) => events.push(event));

    await s3.storage.get('object');

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ command: 'GetObject', attempts: 2, bytes: 5 });
    expect(events[0]).not.toHaveProperty('errorType');
    expect(events[0]?.durationMs).toBeGreaterThanOrEqual(SHORT_IDLE_MS - 20);
  });

  it('names the transport error when every attempt stalled', async () => {
    s3 = await start_scripted_s3(stall_after_ten_bytes);
    const events: StorageRequestEvent[] = [];
    observe_storage_requests(s3.client, (event) => events.push(event));

    await rejection_of(s3.storage.get('object'));

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ attempts: 2, errorType: 'TimeoutError' });
  });
});
