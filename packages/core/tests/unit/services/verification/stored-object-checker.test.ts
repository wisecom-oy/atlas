import { describe, expect, it, vi } from 'vitest';
import {
  StorageUnavailableError,
  UnreadableContentError,
  type TenantContext,
} from '@wisecom/atlas-types';
import {
  MAX_UNREADABLE_IN_A_ROW,
  restart_broken_stream,
  StoredObjectChecker,
} from '@/services/verification/stored-object-checker';
import { logger } from '@/utils/logger';

const DATA_KEY = '_meta/dek.enc';

function s3_error(name: string, status: number): Error {
  return Object.assign(new Error(name), { name, $metadata: { httpStatusCode: status } });
}

/** A checker whose tenant metadata answers unless `metadata_error` is given. */
function make_checker(metadata_error?: Error) {
  const get = vi.fn(async (_key: string) => {
    if (metadata_error !== undefined) throw metadata_error;
    return Buffer.from('wrapped key');
  });
  const checker = new StoredObjectChecker({ storage: { get } } as unknown as TenantContext);
  return { checker, get };
}

const failing = (err: unknown) => (): Promise<never> => Promise.reject(err);
const intact = async (): Promise<'intact'> => 'intact';

describe('StoredObjectChecker (issue #1215)', () => {
  it.each([
    ['a 403', s3_error('AccessDenied', 403)],
    ['a lasting 500', s3_error('InternalError', 500)],
    ['a body that never completed', new StorageUnavailableError('cut off', 12)],
    ['a dropped connection', Object.assign(new Error('aborted'), { code: 'ECONNRESET' })],
  ])('calls an object unreadable after %s while storage answers', async (_name, err) => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const { checker, get } = make_checker();

    await expect(checker.check('item-1', failing(err))).resolves.toBe('unreadable');

    expect(get).toHaveBeenCalledWith(DATA_KEY);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining(`item-1: ${err.name}`));
    await expect(checker.check('item-2', intact)).resolves.toBe('intact');
  });

  it('keeps absence and damage apart and asks storage nothing more for them', async () => {
    const { checker, get } = make_checker();
    const absent = s3_error('NoSuchKey', 404);
    const wrapped = new UnreadableContentError('object is missing', { cause: absent });
    const damaged = new UnreadableContentError('object does not decrypt');

    await expect(checker.check('a', failing(absent))).resolves.toBe('absent');
    await expect(checker.check('b', failing(wrapped))).resolves.toBe('absent');
    await expect(checker.check('c', failing(damaged))).resolves.toBe('damaged');
    expect(get).not.toHaveBeenCalled();
  });

  it('ends with the storage error of the object when the metadata cannot be read either', async () => {
    const { checker } = make_checker(s3_error('SlowDown', 503));
    const outage = new StorageUnavailableError('no answer', 12);
    const later = vi.fn(intact);

    await expect(checker.check('a', failing(outage))).rejects.toBe(outage);
    await expect(checker.check('b', later)).rejects.toBe(outage);
    expect(later).not.toHaveBeenCalled();
  });

  it('ends once too many objects in a row cannot be read, although the metadata can', async () => {
    const { checker } = make_checker();
    const denied = s3_error('AccessDenied', 403);

    for (let i = 1; i < MAX_UNREADABLE_IN_A_ROW; i++) {
      await expect(checker.check(`o-${i}`, failing(denied))).resolves.toBe('unreadable');
    }
    await expect(checker.check('last', failing(denied))).rejects.toBe(denied);
  });

  it.each([
    ['an intact object', intact],
    ['an absent object', failing(s3_error('NoSuchKey', 404))],
  ])('starts the row again after %s', async (_name, answered) => {
    const { checker } = make_checker();
    const denied = s3_error('AccessDenied', 403);

    for (let i = 0; i < MAX_UNREADABLE_IN_A_ROW * 2; i++) {
      await expect(checker.check('refused', failing(denied))).resolves.toBe('unreadable');
      await checker.check('answered', answered);
    }
  });

  it('never records a cancelled read as a failed object', async () => {
    const { checker, get } = make_checker();
    const aborted = Object.assign(new Error('aborted'), { name: 'AbortError' });

    await expect(checker.check('a', failing(aborted))).rejects.toBe(aborted);
    expect(get).not.toHaveBeenCalled();
  });
});

describe('restart_broken_stream', () => {
  it('reads again after a body that broke off, and only once', async () => {
    const cut_off = new StorageUnavailableError('cut off', 1);
    const recovers = vi.fn().mockRejectedValueOnce(cut_off).mockResolvedValue('digest');
    const stays_broken = vi.fn().mockRejectedValue(cut_off);

    await expect(restart_broken_stream(recovers)).resolves.toBe('digest');
    await expect(restart_broken_stream(stays_broken)).rejects.toBe(cut_off);
    expect(stays_broken).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['a request the client already retried', new StorageUnavailableError('no answer', 12)],
    ['a refusal', s3_error('AccessDenied', 403)],
    ['an absent object', s3_error('NoSuchKey', 404)],
  ])('does not repeat %s', async (_name, err) => {
    const read = vi.fn().mockRejectedValue(err);

    await expect(restart_broken_stream(read)).rejects.toBe(err);
    expect(read).toHaveBeenCalledTimes(1);
  });
});
