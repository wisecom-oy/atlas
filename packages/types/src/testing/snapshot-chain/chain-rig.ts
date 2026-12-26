import assert from 'node:assert/strict';
import type { SnapshotChainLink } from '@/domain/shared/snapshot-chain';
import type { ChainReadOptions, ChainReadReport } from '@/ports/shared/chain-read.port';
import type { VersionedTenantBucket } from '@/testing/tenant-context/versioned-tenant-bucket';

/** A stored manifest as the scenarios read and rewrite it. */
export interface StoredChainManifest extends SnapshotChainLink {
  readonly created_at: Date;
  readonly entries: readonly unknown[];
}

/** One backup as the scenarios see it; the id is empty when it wrote no snapshot. */
export interface RigBackup {
  readonly id: string;
  readonly warnings: readonly string[];
}

/** The backup options a scenario uses. */
export interface RigBackupOptions {
  readonly force_full?: boolean;
  readonly should_interrupt?: () => boolean;
}

/** One workload's services over a versioned bucket, with a scripted Graph behind them. */
export interface ChainRig {
  readonly bucket: VersionedTenantBucket;
  /** Replaces a stored object with raw bytes, to give the bucket another history. */
  readonly overwrite: (key: string, data: Buffer) => Promise<void>;
  /** Moves the clock; every backup also moves it forward itself. */
  readonly move_clock: (milliseconds: number) => void;
  readonly put: (item: string) => void;
  readonly remove: (item: string) => void;
  /** Makes Graph refuse the item's content until the returned function is called. */
  readonly refuse_content: (item: string) => () => void;
  readonly back_up: (options?: RigBackupOptions) => Promise<RigBackup>;
  readonly restore: (snapshot_id: string, options?: ChainReadOptions) => Promise<ChainReadReport>;
  readonly verify: (snapshot_id: string) => Promise<ChainReadReport>;
  /** The items a save of the snapshot writes, by name and sorted. */
  readonly items_of: (snapshot_id: string, options?: ChainReadOptions) => Promise<string[]>;
  readonly status: () => Promise<{ readonly is_up_to_date: boolean }>;
  readonly prune: (before: Date) => Promise<unknown>;
  readonly delete_snapshot: (snapshot_id: string) => Promise<unknown>;
  readonly erase: () => Promise<unknown>;
  readonly read_manifest: (snapshot_id: string) => Promise<StoredChainManifest | undefined>;
  readonly manifest_key: (snapshot_id: string) => string;
  readonly snapshot_summary_key: string;
}

/** One behavior every workload's chain has to show. It rejects when the workload does not. */
export interface ChainScenario {
  readonly name: string;
  readonly run: (rig: ChainRig) => Promise<void>;
}

/** Backs each item up in a run of its own and returns the snapshot ids. */
export async function back_up_each(rig: ChainRig, items: readonly string[]): Promise<string[]> {
  const ids: string[] = [];
  for (const item of items) {
    rig.put(item);
    ids.push((await rig.back_up()).id);
  }
  return ids;
}

/** Removes a manifest behind Atlas's back, as a lifecycle rule or a partial copy does. */
export async function lose_manifest(rig: ChainRig, snapshot_id: string): Promise<void> {
  await rig.bucket.storage.delete(rig.manifest_key(snapshot_id));
}

/** Rewrites one encrypted JSON object in place. */
export async function rewrite_json(
  { bucket: { ctx, storage }, overwrite }: ChainRig,
  key: string,
  change: (value: Record<string, unknown>) => Record<string, unknown>,
): Promise<void> {
  const value = JSON.parse(ctx.decrypt(await storage.get(key), key).toString('utf-8')) as Record<
    string,
    unknown
  >;
  await overwrite(key, ctx.encrypt(Buffer.from(JSON.stringify(change(value))), key));
}

/** Drops the links from every summary row, as a release that does not know them does. */
export async function strip_row_links(rig: ChainRig): Promise<void> {
  await rewrite_json(rig, rig.snapshot_summary_key, (summary) => ({
    ...summary,
    snapshots: (summary.snapshots as Record<string, unknown>[]).map(
      ({ builds_on: _link, ...row }) => row,
    ),
  }));
}

/** Makes a manifest one that release 7.6.1 wrote, without its place in the chain. */
export async function strip_manifest_link(rig: ChainRig, snapshot_id: string): Promise<void> {
  await rewrite_json(
    rig,
    rig.manifest_key(snapshot_id),
    ({ builds_on: _link, captured_scopes: _scopes, ...manifest }) => manifest,
  );
}

/** Checks that the snapshot restores and saves exactly `items`, with nothing to say about it. */
export async function assert_whole(
  rig: ChainRig,
  snapshot_id: string,
  items: readonly string[],
): Promise<void> {
  assert.deepEqual(await rig.items_of(snapshot_id), items);
  for (const report of [await rig.restore(snapshot_id), await rig.verify(snapshot_id)]) {
    assert.equal(report.missing_snapshot_ids, undefined);
    assert.equal(report.chain_unverified, undefined);
  }
}

/** Checks that the snapshot restores exactly `items`, but could not be checked for a gap. */
export async function assert_unverified(
  rig: ChainRig,
  snapshot_id: string,
  items: readonly string[],
): Promise<void> {
  assert.deepEqual(await rig.items_of(snapshot_id), items);
  for (const report of [await rig.restore(snapshot_id), await rig.verify(snapshot_id)]) {
    assert.equal(report.missing_snapshot_ids, undefined);
    assert.equal(report.chain_unverified, true);
  }
}

/** Checks that restore, save and verify refuse the snapshot and name the missing one. */
export async function assert_refused(
  rig: ChainRig,
  snapshot_id: string,
  missing_id: string,
): Promise<void> {
  const runs = [
    (): Promise<unknown> => rig.restore(snapshot_id),
    (): Promise<unknown> => rig.items_of(snapshot_id),
    (): Promise<unknown> => rig.verify(snapshot_id),
  ];
  for (const run of runs) {
    await assert.rejects(run, (error: Error & { missing_snapshot_ids?: string[] }) => {
      assert.deepEqual(error.missing_snapshot_ids, [missing_id]);
      assert.ok(error.message.includes(missing_id), error.message);
      return true;
    });
  }
}
