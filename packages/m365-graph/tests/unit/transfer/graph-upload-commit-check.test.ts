/**
 * A committing upload chunk that ended without a clear answer is settled by reading the target: a
 * higher count of matching items means the commit landed, so the upload succeeded and nothing is
 * sent again. Anything short of that keeps the `UploadCommitUnknownError`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { UploadCommitUnknownError } from '@wisecom/atlas-types';
import { run_with_abort_signal } from '@wisecom/atlas-core/services/shared/graph-traffic/graph-request-context';
import {
  COMMIT_CHECK_DELAYS_MS,
  upload_confirming_commit,
  type CommittedItemCounter,
} from '@/transfer/graph-upload-commit-check';

vi.mock('@wisecom/atlas-core/utils/logger', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const LABEL = 'attachment "Report.docx"';

function commit_unknown(): UploadCommitUnknownError {
  const timeout = Object.assign(new Error('Request timed out'), { code: 'ETIMEDOUT' });
  return new UploadCommitUnknownError(
    { range: 'bytes 0-4194303/4194304', item: 'attachment' },
    'ETIMEDOUT',
    { cause: timeout },
  );
}

/** A counter answering each read from `counts` in turn, repeating the last one. */
function counter_of(counts: ReadonlyArray<number | Error>) {
  let reads = 0;
  const count_items = vi.fn<CommittedItemCounter>(async () => {
    const answer = counts[Math.min(reads++, counts.length - 1)];
    if (answer instanceof Error) throw answer;
    return answer ?? 0;
  });
  return count_items;
}

/** Runs the check and settles it once `ms` of fake time has passed. */
async function settle(promise: Promise<void>, ms = 60_000): Promise<unknown> {
  const outcome = promise.then(
    () => 'uploaded',
    (err: unknown) => err,
  );
  await vi.advanceTimersByTimeAsync(ms);
  return outcome;
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('upload_confirming_commit', () => {
  it('reads the target once before an upload that succeeds', async () => {
    const count_items = counter_of([0]);

    expect(
      await settle(upload_confirming_commit({ label: LABEL, count_items }, async () => {})),
    ).toBe('uploaded');
    expect(count_items).toHaveBeenCalledTimes(1);
  });

  it('settles an ambiguous commit as uploaded when the item appears on a later read', async () => {
    const count_items = counter_of([1, 1, 1, 2]);
    const upload = vi.fn(async () => {
      throw commit_unknown();
    });

    expect(await settle(upload_confirming_commit({ label: LABEL, count_items }, upload))).toBe(
      'uploaded',
    );
    expect(upload).toHaveBeenCalledTimes(1);
    expect(count_items).toHaveBeenCalledTimes(4);
  });

  it('keeps the unknown outcome when no read finds a new item', async () => {
    const err = commit_unknown();
    const count_items = counter_of([1]);

    const outcome = await settle(
      upload_confirming_commit({ label: LABEL, count_items }, async () => {
        throw err;
      }),
    );

    expect(outcome).toBe(err);
    expect(count_items).toHaveBeenCalledTimes(1 + COMMIT_CHECK_DELAYS_MS.length);
  });

  it('spreads the reads over the check delays', async () => {
    const count_items = counter_of([0]);
    const outcome = settle(
      upload_confirming_commit({ label: LABEL, count_items }, async () => {
        throw commit_unknown();
      }),
      0,
    );

    await vi.advanceTimersByTimeAsync(0);
    expect(count_items).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(count_items).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(25_000);
    expect(count_items).toHaveBeenCalledTimes(5);
    expect(await outcome).toBeInstanceOf(UploadCommitUnknownError);
  });

  it('rethrows any other upload failure without reading the target again', async () => {
    const refused = new Error('HTTP 400 invalidRequest');
    const count_items = counter_of([0, 1]);

    const outcome = await settle(
      upload_confirming_commit({ label: LABEL, count_items }, async () => {
        throw refused;
      }),
    );

    expect(outcome).toBe(refused);
    expect(count_items).toHaveBeenCalledTimes(1);
  });

  it('keeps the unknown outcome when a read during the check fails', async () => {
    const err = commit_unknown();
    const count_items = counter_of([0, new Error('HTTP 503'), 1]);

    const outcome = await settle(
      upload_confirming_commit({ label: LABEL, count_items }, async () => {
        throw err;
      }),
    );

    expect(outcome).toBe(err);
    expect(count_items).toHaveBeenCalledTimes(2);
  });

  it('still uploads, unchecked, when the count before the upload cannot be read', async () => {
    const err = commit_unknown();
    const count_items = counter_of([new Error('HTTP 503'), 1]);
    const upload = vi.fn(async () => {
      throw err;
    });

    const outcome = await settle(upload_confirming_commit({ label: LABEL, count_items }, upload));

    expect(upload).toHaveBeenCalledTimes(1);
    expect(outcome).toBe(err);
    expect(count_items).toHaveBeenCalledTimes(1);
  });

  it('does not read the target after Ctrl+C', async () => {
    const err = commit_unknown();
    const count_items = counter_of([0, 1]);
    const controller = new AbortController();
    const upload = async (): Promise<void> => {
      controller.abort();
      throw err;
    };

    const outcome = await settle(
      run_with_abort_signal(controller.signal, () =>
        upload_confirming_commit({ label: LABEL, count_items }, upload),
      ),
    );

    expect(outcome).toBe(err);
    expect(count_items).toHaveBeenCalledTimes(1);
  });
});
