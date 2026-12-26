import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConfigError, type ObjectLockRequest } from '@wisecom/atlas-types';
import { in_memory_tenant_context } from '@wisecom/atlas-types/testing/tenant-context/in-memory-tenant-context';
import {
  build_object_lock_request,
  compute_stepped_retain_until_utc,
  RETENTION_EXTENSION_STEP_DAYS,
} from '@/services/shared/object-lock/object-lock-policy';
import {
  apply_run_retention,
  UNLOCKED_STATE_WRITE,
} from '@/services/shared/object-lock/run-object-lock';

const DAY_MS = 86_400_000;
const EXTENDING: ObjectLockRequest = { retention_days: 90, extend_retention: true };

beforeEach(() => vi.useFakeTimers({ toFake: ['Date'], now: Date.UTC(2026, 5, 15, 12) }));
afterEach(() => vi.useRealTimers());

describe('compute_stepped_retain_until_utc', () => {
  it.each([1, 7, 30, 90, 365])('%i days: covers the period, at most one step more', (days) => {
    const step_ms = Math.min(days, RETENTION_EXTENSION_STEP_DAYS) * DAY_MS;
    const dates = new Set<string>();
    for (let hour = 0; hour < 24 * 60; hour++) {
      const until = compute_stepped_retain_until_utc(days);
      const extra_ms = Date.parse(until) - (Date.now() + days * DAY_MS);
      expect(extra_ms).toBeGreaterThanOrEqual(0);
      expect(extra_ms).toBeLessThan(step_ms);
      dates.add(until);
      vi.setSystemTime(Date.now() + DAY_MS / 24);
    }
    expect(dates.size).toBeLessThanOrEqual(Math.ceil((60 * DAY_MS) / step_ms) + 1);
  });
});

describe('build_object_lock_request', () => {
  it('names the option only when it is on', () => {
    expect(build_object_lock_request({ retention_days: 90, extend_retention: true })).toEqual({
      mode: 'GOVERNANCE',
      ...EXTENDING,
    });
    expect(
      build_object_lock_request({ retention_days: 90, extend_retention: false }),
    ).not.toHaveProperty('extend_retention');
  });
});

describe('apply_run_retention with extend_retention', () => {
  it('gives the manifest and the writes the stepped date, and notes what was written', async () => {
    const { ctx, retention_of } = in_memory_tenant_context();
    const until = compute_stepped_retain_until_utc(90);

    const run = await apply_run_retention(ctx, EXTENDING);
    await run.ctx.storage.put('content', Buffer.from('x'));
    await run.ctx.storage.copy('content', 'copied');
    await run.ctx.storage.put('state', Buffer.from('x'), undefined, UNLOCKED_STATE_WRITE);
    await run.ctx.storage.put('own', Buffer.from('x'), undefined, {
      mode: 'GOVERNANCE',
      retain_until: '2026-07-01T00:00:00.000Z',
    });

    expect(run.object_lock?.effective).toEqual({ mode: 'GOVERNANCE', retain_until: until });
    expect(retention_of('content')?.retain_until.toISOString()).toBe(until);
    expect([...(run.extension?.locked_keys ?? [])]).toEqual(['content', 'copied']);
  });

  it('does not note a write that failed', async () => {
    const { ctx } = in_memory_tenant_context();
    const run = await apply_run_retention(ctx, EXTENDING);
    await run.ctx.storage.put('content', Buffer.from('x'));

    const again = run.ctx.storage.put('other', Buffer.from('x'), undefined, undefined, '"none"');

    await expect(again).rejects.toThrow();
    expect([...(run.extension?.locked_keys ?? [])]).toEqual(['content']);
  });

  it('keeps the exact date and extends nothing without the option', async () => {
    const { ctx } = in_memory_tenant_context();

    const run = await apply_run_retention(ctx, { retention_days: 90 });

    expect(run.extension).toBeUndefined();
    expect(run.object_lock?.effective.retain_until).toBe(
      new Date(Date.now() + 90 * DAY_MS).toISOString(),
    );
  });

  it('refuses the option without a period, and on storage that cannot extend', async () => {
    const { ctx } = in_memory_tenant_context();
    await expect(apply_run_retention(ctx, { extend_retention: true })).rejects.toThrow(ConfigError);

    const storage = Object.assign(ctx.storage, { set_retention: undefined });
    await expect(apply_run_retention({ ...ctx, storage }, EXTENDING)).rejects.toThrow(
      /cannot extend/,
    );
  });
});
