import {
  HASHED_OBJECT_ID_LENGTH,
  type HashedFolderRun,
  type Manifest,
  type OutlookIdPlacement,
  type OutlookSnapshotIdSets,
} from '@wisecom/atlas-types';
import { is_json_record } from '@wisecom/atlas-core/services/shared/stored-objects/stored-json-reader';
import { hash_object_id, is_hashed_ids } from '@/services/catalog/hashed-object-ids';
import {
  recorded_removals,
  records_placement,
  type RecordedRemoval,
  WHOLE_MAILBOX,
} from '@/services/shared/removed-object-runs';

/** A message ID and the folder it is in or left, when that is known. */
interface PlacedId {
  readonly object_id: string;
  readonly folder_id: string | undefined;
}

/** What placing a manifest's IDs needs beyond the manifest, for one that does not record it. */
export interface PlacementFacts {
  readonly removals: Iterable<RecordedRemoval>;
  /** Whether the run saved the link that covers its entries in this folder. */
  readonly is_finished: (folder_id: string) => boolean;
}

/**
 * The folders of a manifest's hashed IDs. `object_ids` and `removed_ids` name each message once, in
 * the order it first appears, so a removal by a second folder is kept beside them. Undefined for a
 * manifest that does not record its folders, when no `facts` from its chain fill them in.
 */
export function placement_of_manifest(
  manifest: Manifest,
  facts: PlacementFacts | undefined = own_facts(manifest),
): OutlookIdPlacement | undefined {
  if (facts === undefined) return undefined;
  const unfinished_ids = new Set(manifest.open_locations?.unfinished_object_ids);
  const last_folders = new Map<string, PlacedId>();
  for (const { object_id, folder_id } of manifest.entries) {
    const is_settled = folder_id && facts.is_finished(folder_id) && !unfinished_ids.has(object_id);
    last_folders.set(object_id, { object_id, folder_id: is_settled ? folder_id : undefined });
  }
  const first_removals = new Map<string, PlacedId>();
  const repeated: PlacedId[] = [];
  for (const { object_id, scope } of facts.removals) {
    // A removal whose folder cannot be known hides the message everywhere, as a mailbox-wide one.
    const placed = { object_id, folder_id: scope === WHOLE_MAILBOX ? undefined : scope };
    if (first_removals.has(object_id)) repeated.push(placed);
    else first_removals.set(object_id, placed);
  }
  return {
    object_runs: runs_of([...last_folders.values()]),
    removed_runs: runs_of([...first_removals.values()]),
    repeated_removed_ids: repeated.map(({ object_id }) => hash_object_id(object_id)).join(''),
    repeated_removed_runs: runs_of(repeated),
  };
}

/** A placement that knows no folder, so any removal hides a message, as before issue #1156. */
export function unknown_placement(
  sets: Pick<OutlookSnapshotIdSets, 'object_ids' | 'removed_ids'>,
): OutlookIdPlacement {
  return {
    object_runs: [{ count: sets.object_ids.length / HASHED_OBJECT_ID_LENGTH }],
    removed_runs: [{ count: sets.removed_ids.length / HASHED_OBJECT_ID_LENGTH }],
    repeated_removed_ids: '',
    repeated_removed_runs: [],
  };
}

/**
 * Reads the stored placement of the given ID sets. Undefined when it is absent or malformed; the
 * caller then takes it from the snapshot's manifest.
 */
export function parse_id_placement(
  value: unknown,
  sets: Pick<OutlookSnapshotIdSets, 'object_ids' | 'removed_ids'>,
): OutlookIdPlacement | undefined {
  if (!is_json_record(value)) return undefined;
  const { object_runs, removed_runs, repeated_removed_ids, repeated_removed_runs } = value;
  if (!is_hashed_ids(repeated_removed_ids)) return undefined;
  if (!is_runs_over(object_runs, sets.object_ids)) return undefined;
  if (!is_runs_over(removed_runs, sets.removed_ids)) return undefined;
  if (!is_runs_over(repeated_removed_runs, repeated_removed_ids)) return undefined;
  return { object_runs, removed_runs, repeated_removed_ids, repeated_removed_runs };
}

function own_facts(manifest: Manifest): PlacementFacts | undefined {
  if (!records_placement(manifest)) return undefined;
  const unfinished = new Set(manifest.unfinished_folder_ids);
  return {
    removals: recorded_removals(manifest),
    is_finished: (folder_id) => !unfinished.has(folder_id),
  };
}

function runs_of(placed: readonly PlacedId[]): HashedFolderRun[] {
  const runs: HashedFolderRun[] = [];
  let start = 0;
  for (let i = 1; i <= placed.length; i++) {
    const { folder_id } = placed[start]!;
    if (i < placed.length && placed[i]!.folder_id === folder_id) continue;
    runs.push({ count: i - start, ...(folder_id && { folder: hash_object_id(folder_id) }) });
    start = i;
  }
  return runs;
}

/** Whether a stored value is a list of runs that covers the hashed IDs exactly. */
function is_runs_over(value: unknown, hashed_ids: string): value is HashedFolderRun[] {
  if (!Array.isArray(value) || !value.every(is_run)) return false;
  const count = value.reduce((sum, run) => sum + run.count, 0);
  return count === hashed_ids.length / HASHED_OBJECT_ID_LENGTH;
}

function is_run(value: unknown): value is HashedFolderRun {
  return (
    is_json_record(value) &&
    Number.isInteger(value.count) &&
    (value.count as number) >= 0 &&
    (value.folder === undefined || is_hashed_ids(value.folder))
  );
}
