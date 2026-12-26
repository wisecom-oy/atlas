import type { ObjectStorage } from '@/ports/storage/object-storage.port';
import type { SnapshotPruneOptions, SnapshotPruneResult } from '@/ports/retention/use-case.port';

/** The content objects a prune's sweep kept and deleted, each in listing order. */
export interface ContentSweepOutcome {
  readonly kept: string[];
  readonly deleted: string[];
}

/** Every current key under the prefixes, as a consumer listing the bucket collects candidates. */
export async function content_keys_under(
  storage: ObjectStorage,
  prefixes: readonly string[],
): Promise<string[]> {
  return (await Promise.all(prefixes.map((prefix) => storage.list(prefix)))).flat();
}

/**
 * Runs a real prune whose cut-off removes no snapshot, so its content sweep alone decides, and
 * reports what became of each content object. Deletes from the bucket it is given.
 */
export async function run_content_sweep(
  storage: ObjectStorage,
  prefixes: readonly string[],
  prune: (options: SnapshotPruneOptions) => Promise<SnapshotPruneResult>,
): Promise<ContentSweepOutcome> {
  const before = await content_keys_under(storage, prefixes);
  const result = await prune({ before: new Date(0) });
  if (result.content_sweep_skipped !== undefined) {
    throw new Error(`The sweep did not run: ${result.content_sweep_skipped}`);
  }
  const left = new Set(await content_keys_under(storage, prefixes));
  return {
    kept: before.filter((key) => left.has(key)),
    deleted: before.filter((key) => !left.has(key)),
  };
}
