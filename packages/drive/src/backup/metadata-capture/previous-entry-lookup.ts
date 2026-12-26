import { logger } from '@wisecom/atlas-core/utils/logger';
import { is_active_run_cancelled } from '@wisecom/atlas-core/services/shared/graph-traffic/graph-request-context';
import type { DriveManifestEntry } from '@/drive-ports';

/** Finds the newest entry an earlier snapshot holds for a file, or undefined. */
export type PreviousEntryLookup = (file_id: string) => Promise<DriveManifestEntry | undefined>;

/** A lookup for a run with no earlier snapshot, or a caller that never needs one. */
export const NO_PREVIOUS_ENTRIES: PreviousEntryLookup = () => Promise.resolve(undefined);

/** The newest earlier entry of every file by id, or undefined when the snapshots cannot be read. */
export type PreviousEntriesLoader = () => Promise<
  ReadonlyMap<string, DriveManifestEntry> | undefined
>;

/** A loader for a run with no earlier snapshot. */
export const EMPTY_PREVIOUS_ENTRIES: PreviousEntriesLoader = () => Promise.resolve(new Map());

/** The two ways a run reads its earlier snapshots, over one shared read. */
export interface PreviousEntries {
  readonly find: PreviousEntryLookup;
  readonly load_all: PreviousEntriesLoader;
}

/**
 * Reads the earlier snapshots at most once per run, and only when a run first asks. That happens
 * when a file's sharing or folder changed and its content did not: the new entry reuses the stored
 * blob instead of downloading the file again. Reading the chain costs one manifest read per
 * earlier snapshot, so a run with no such file reads nothing.
 *
 * A chain that cannot be read (a damaged manifest, say) is logged, `find` answers undefined and
 * `load_all` too. The caller then downloads the file as for a content change, which costs time but
 * never loses the change.
 */
export function create_previous_entries(
  load_entries: () => Promise<readonly DriveManifestEntry[]>,
): PreviousEntries {
  let loaded: Promise<ReadonlyMap<string, DriveManifestEntry> | undefined> | undefined;
  const load_all: PreviousEntriesLoader = () => (loaded ??= load_entry_map(load_entries));
  return { load_all, find: async (file_id) => (await load_all())?.get(file_id) };
}

async function load_entry_map(
  load_entries: () => Promise<readonly DriveManifestEntry[]>,
): Promise<ReadonlyMap<string, DriveManifestEntry> | undefined> {
  try {
    const entries = await load_entries();
    return new Map(entries.map((entry) => [entry.file_id, entry]));
  } catch (err) {
    if (is_active_run_cancelled()) throw err;
    logger.warn(
      'Earlier snapshots could not be read to carry a sharing or folder change forward; the files ' +
        `it affects are downloaded again instead: ${err instanceof Error ? err.message : String(err)}`,
    );
    return undefined;
  }
}
