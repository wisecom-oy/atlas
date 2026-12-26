import { ObjectLockRetainedError } from '@/errors/atlas-errors';
import type { DeletionResult } from '@/ports/deletion/use-case.port';
import type { VersionedTenantBucket } from '@/testing/tenant-context/versioned-tenant-bucket';

/** One workload's backup and deletion services over a versioned bucket and a scripted Graph. */
export interface ErasedOwnerRig {
  readonly bucket: VersionedTenantBucket;
  /** Gives the owner another item, which the next delta lists. */
  readonly add_item: (id: string) => void;
  /** Backs the owner up; returns the id of the snapshot written, undefined when none was. */
  readonly back_up: (force_full?: boolean) => Promise<string | undefined>;
  readonly erase: () => Promise<DeletionResult>;
  readonly delete_snapshot: (snapshot_id: string) => Promise<DeletionResult>;
  /** The items a restore of the newest snapshot can write: listed in it and still stored. */
  readonly restorable: () => Promise<string[]>;
}

/** Every item an owner holds once `back_up_with_retained_head` ran, as `restorable` sorts them. */
export const ALL_ITEMS: readonly string[] = ['a', 'b', 'c', 'd'];

/** Backs up three items without a lock and a fourth with one. Returns the locked snapshot's id. */
export async function back_up_with_retained_head(rig: ErasedOwnerRig): Promise<string> {
  for (const id of ['a', 'b', 'c']) rig.add_item(id);
  await rig.back_up();
  rig.add_item('d');
  const locked = await rig.bucket.retain_run(new ObjectLockRetainedError('locked'), () =>
    rig.back_up(),
  );
  if (locked === undefined) throw new Error('the locked run wrote no snapshot');
  return locked;
}

/** What the next backup left restorable after a deletion that died at one write. */
export interface KilledErasure {
  readonly killed_at_write: number;
  readonly restorable: string[];
}

/**
 * Kills the owner's deletion at every write it makes, each time on a fresh owner whose head is
 * locked, backs the owner up again, and reports what that backup can restore.
 */
export async function back_up_after_killed_erasures(
  build: () => ErasedOwnerRig,
): Promise<KilledErasure[]> {
  const runs: KilledErasure[] = [];
  for (let killed_at_write = 0; ; killed_at_write++) {
    const rig = build();
    await back_up_with_retained_head(rig);
    const { finished } = await rig.bucket.kill_at(killed_at_write, rig.erase);
    await rig.back_up();
    runs.push({ killed_at_write, restorable: await rig.restorable() });
    if (finished) return runs;
  }
}
