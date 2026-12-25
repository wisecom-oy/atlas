import { describe, expect, it } from 'vitest';
import { StorageUnavailableError, type TenantContext } from '@wisecom/atlas-types';
import {
  StorageReadFailure,
  find_storage_read_failure,
  read_content_to_restore,
} from '@/services/shared/stored-objects/storage-read-failure';

const KEY = 'data/owner/item-1';

function context(read: () => Promise<Buffer>, decrypt = (data: Buffer): Buffer => data) {
  return { storage: { get: read }, decrypt } as unknown as TenantContext;
}

/** What reading an object rejects with when storage rejects with `failure`. */
async function read_error(failure: Error): Promise<unknown> {
  const ctx = context(() => Promise.reject(failure));
  return read_content_to_restore(ctx, KEY).then(
    () => undefined,
    (err: unknown) => err,
  );
}

describe('read_content_to_restore', () => {
  it('returns the decrypted content', async () => {
    const ctx = context(
      async () => Buffer.from('Ebody'),
      (data) => data.subarray(1),
    );

    expect(await read_content_to_restore(ctx, KEY)).toEqual(Buffer.from('body'));
  });

  it.each([
    ['an endpoint that never answered', new StorageUnavailableError('no answer', 3)],
    ['a refused read', Object.assign(new Error('Access Denied'), { name: 'AccessDenied' })],
    ['a 503', Object.assign(new Error('busy'), { $metadata: { httpStatusCode: 503 } })],
  ])('marks %s as a storage failure and keeps its error', async (_what, failure) => {
    const err = await read_error(failure);

    expect(err).toBeInstanceOf(StorageReadFailure);
    expect((err as StorageReadFailure).storage_error).toBe(failure);
  });

  it('names storage as the side that dropped the connection', async () => {
    const err = await read_error(Object.assign(new Error('aborted'), { code: 'ECONNRESET' }));

    expect((err as StorageReadFailure).storage_error).toBeInstanceOf(StorageUnavailableError);
  });

  it('keeps the error of a missing object, which is damage to that object alone', async () => {
    const missing = Object.assign(new Error('no such key'), { name: 'NoSuchKey' });

    expect(await read_error(missing)).toBe(missing);
  });

  it('keeps the error of an object that does not decrypt', async () => {
    const damaged = new Error('Unsupported state or unable to authenticate data');
    const ctx = context(
      async () => Buffer.from('body'),
      () => {
        throw damaged;
      },
    );

    await expect(read_content_to_restore(ctx, KEY)).rejects.toBe(damaged);
  });
});

describe('find_storage_read_failure', () => {
  it('finds the marker below other errors, and ends on a cycle of causes', () => {
    const failure = new StorageReadFailure(new Error('no answer'));
    const cyclic = new Error('outer');
    cyclic.cause = cyclic;

    expect(find_storage_read_failure(new Error('outer', { cause: failure }))).toBe(failure);
    expect(find_storage_read_failure(cyclic)).toBeUndefined();
  });
});
