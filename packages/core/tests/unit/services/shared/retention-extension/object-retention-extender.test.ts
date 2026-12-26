import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { StorageObjectRetention } from '@wisecom/atlas-types';
import {
  MAX_FAILURES_IN_A_ROW,
  ObjectRetentionExtender,
} from '@/services/shared/retention-extension/object-retention-extender';
import { logger } from '@/utils/logger';

const HOUR_MS = 3_600_000;
const TARGET: StorageObjectRetention = {
  mode: 'GOVERNANCE',
  retain_until: new Date(Date.now() + 1000 * HOUR_MS),
};

function in_hours(hours: number, mode: StorageObjectRetention['mode'] = 'GOVERNANCE') {
  return { mode, retain_until: new Date(Date.now() + hours * HOUR_MS) };
}

/** A storage that answers each key's retention from `held` and records what is set. */
function storage_with(held: Record<string, StorageObjectRetention | undefined>) {
  return {
    read_retention: vi.fn(async (key: string) => held[key]),
    set_retention: vi.fn(async (_key: string, _retention: StorageObjectRetention) => undefined),
  };
}

const many = (count: number) => new Set(Array.from({ length: count }, (_, i) => `k${i}`));

beforeEach(() => {
  vi.restoreAllMocks();
  vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
});

describe('ObjectRetentionExtender', () => {
  it('extends a shorter lock and one that never was, and leaves the rest alone', async () => {
    const storage = storage_with({
      short: in_hours(10),
      exact: { ...TARGET },
      longer: in_hours(2000),
      unlocked: undefined,
    });
    const extender = new ObjectRetentionExtender(storage, TARGET, () => true);

    await extender.extend(new Set(['short', 'exact', 'longer', 'unlocked']));

    expect(storage.set_retention.mock.calls).toEqual([
      ['short', TARGET],
      ['unlocked', TARGET],
    ]);
    expect(extender.tally).toMatchObject({ extended: 2, already_sufficient: 2, failed: 0 });
  });

  it('keeps the mode of a lock in force and gives an expired one the mode of the run', async () => {
    const storage = storage_with({
      compliance: in_hours(10, 'COMPLIANCE'),
      expired: in_hours(-1, 'COMPLIANCE'),
    });

    await new ObjectRetentionExtender(storage, TARGET, () => true).extend(
      new Set(['compliance', 'expired']),
    );

    expect(storage.set_retention).toHaveBeenCalledWith('compliance', {
      mode: 'COMPLIANCE',
      retain_until: TARGET.retain_until,
    });
    expect(storage.set_retention).toHaveBeenCalledWith('expired', TARGET);
  });

  it('goes on past a failed object and keeps the first reason', async () => {
    const storage = storage_with({});
    storage.set_retention.mockImplementation(async (key) => {
      if (key === 'k1') throw Object.assign(new Error('denied'), { name: 'AccessDenied' });
    });
    const extender = new ObjectRetentionExtender(storage, TARGET, () => true);

    await extender.extend(many(4));

    expect(extender.tally).toEqual({
      extended: 3,
      already_sufficient: 0,
      failed: 1,
      first_failure: 'AccessDenied: denied',
    });
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('k1'));
  });

  it('gives up when every object fails, and counts those it never reached as failed', async () => {
    const storage = storage_with({});
    storage.read_retention.mockRejectedValue(new Error('denied'));
    const extender = new ObjectRetentionExtender(storage, TARGET, () => true);

    await extender.extend(many(5000));

    expect(storage.read_retention.mock.calls.length).toBeLessThan(MAX_FAILURES_IN_A_ROW + 32);
    expect(extender.tally.failed).toBe(5000);
    expect(vi.mocked(logger.warn).mock.calls.length).toBe(5);
  });

  it('stops between objects when it may not continue', async () => {
    const storage = storage_with({});
    let asked = 0;
    const extender = new ObjectRetentionExtender(storage, TARGET, () => ++asked <= 40);

    await extender.extend(many(100));

    expect(extender.tally).toMatchObject({ extended: 40, failed: 60 });
  });
});
