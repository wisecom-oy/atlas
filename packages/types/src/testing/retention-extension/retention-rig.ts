import assert from 'node:assert/strict';
import type { ObjectLockRequest, RetentionExtensionReport } from '@/ports/backup/use-case.port';
import type { StorageObjectRetention } from '@/ports/storage/object-storage.port';
import type { InMemoryTenantContext } from '@/testing/tenant-context/in-memory-tenant-context';

export const DAY_MS = 86_400_000;

/** The step a run that extends retention rounds its date up to, for periods of 30 days or more. */
const STEP_MS = 30 * DAY_MS;

/** The backup options the scenarios use. */
export interface RetentionRunOptions {
  readonly object_lock_request?: ObjectLockRequest;
  readonly force_full?: boolean;
}

/** One backup as the scenarios see it. */
export interface RetentionRun {
  readonly healthy: boolean;
  readonly errors: readonly string[];
  readonly report: RetentionExtensionReport | undefined;
}

/** One workload's backup service and real repositories over a bucket that keeps locks. */
export interface RetentionRig {
  readonly bucket: InMemoryTenantContext;
  /** Adds an item, or changes the one that has this name. */
  readonly put: (item: string) => void;
  readonly back_up: (options?: RetentionRunOptions) => Promise<RetentionRun>;
  readonly move_clock: (milliseconds: number) => void;
  /** Whether a key holds content, as opposed to a manifest, shard or run state. */
  readonly is_content: (key: string) => boolean;
  /** Whether the documents of older snapshots are part of the newest one. */
  readonly is_chain: boolean;
}

/** One behavior every workload has to show. It rejects when the workload does not. */
export interface RetentionScenario {
  readonly name: string;
  readonly run: (rig: RetentionRig) => Promise<void>;
}

export const EXTENDING: RetentionRunOptions = {
  object_lock_request: { mode: 'GOVERNANCE', retention_days: 90, extend_retention: true },
};

/** Moves the clock to an hour after the date changes, so a scenario controls when it changes. */
export function start_retention_step(rig: RetentionRig): void {
  rig.move_clock(STEP_MS - (Date.now() % STEP_MS) + 3_600_000);
}

/** The date a run with {@link EXTENDING} locks until, worked out apart from the code under test. */
export function expected_date(): number {
  return (Math.floor(Date.now() / STEP_MS) + 4) * STEP_MS;
}

/** Every locked key with the time its lock ends. */
export function locks(rig: RetentionRig): Map<string, number> {
  const found = new Map<string, number>();
  for (const key of rig.bucket.keys()) {
    const retention = rig.bucket.retention_of(key);
    if (retention) found.set(key, retention.retain_until.getTime());
  }
  return found;
}

export function content_keys(rig: RetentionRig): string[] {
  return rig.bucket.keys().filter(rig.is_content);
}

/** Runs a backup that has to end healthy. */
export async function back_up_healthy(
  rig: RetentionRig,
  options?: RetentionRunOptions,
): Promise<RetentionRun> {
  const result = await rig.back_up(options);
  assert.deepEqual(result.errors, []);
  assert.equal(result.healthy, true);
  return result;
}

/** The keys whose retention a run reads and sets. */
export interface RetentionCalls {
  readonly read: string[];
  readonly set: string[];
}

/** Records the retention calls from here on. `refuse` makes setting a key's retention fail. */
export function record_retention_calls(
  rig: RetentionRig,
  refuse: (key: string) => boolean = () => false,
): RetentionCalls {
  const { storage } = rig.bucket.ctx;
  const read = storage.read_retention!.bind(storage);
  const set = storage.set_retention!.bind(storage);
  const calls: RetentionCalls = { read: [], set: [] };
  Object.assign(storage, {
    read_retention: (key: string) => {
      calls.read.push(key);
      return read(key);
    },
    set_retention: async (key: string, retention: StorageObjectRetention) => {
      calls.set.push(key);
      if (refuse(key)) throw Object.assign(new Error('no permission'), { name: 'AccessDenied' });
      await set(key, retention);
    },
  });
  return calls;
}
