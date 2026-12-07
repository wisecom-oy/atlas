import { NotFoundError } from '@wisecom/atlas-types';

/** The snapshot entries a list of IDs selected, and the IDs that selected none. */
export interface EntryIdSelection<T> {
  readonly entries: T[];
  readonly unmatched_ids: string[];
}

/** How a workload names its entries: how to read an entry's ID, and the noun for error text. */
export interface EntryIdSelector<T> {
  readonly id_of: (entry: T) => string;
  readonly noun: string;
}

/**
 * Selects the snapshot entries whose ID is in `ids`, in snapshot order. IDs are Graph IDs and are
 * matched exactly. `undefined` selects every entry, which is a full restore. An ID listed twice is
 * reported at most once.
 *
 * Matching reads the manifest only, so a caller runs it before any Graph request. When no ID
 * matched, an empty list included, it throws `NotFoundError`: an empty selection never widens into a
 * whole-snapshot restore, and a mistyped ID fails before anything is written. IDs that matched
 * nothing while others matched are returned for the caller to report.
 */
export function select_entries_by_id<T>(
  entries: readonly T[],
  ids: readonly string[] | undefined,
  selector: EntryIdSelector<T>,
): EntryIdSelection<T> {
  if (ids === undefined) return { entries: [...entries], unmatched_ids: [] };

  const wanted = new Set(ids);
  const selected = entries.filter((entry) => wanted.has(selector.id_of(entry)));
  const known = new Set(entries.map(selector.id_of));
  const unmatched_ids = [...wanted].filter((id) => !known.has(id));
  if (selected.length === 0) throw no_match_error(unmatched_ids, selector.noun);
  return { entries: selected, unmatched_ids };
}

function no_match_error(unmatched_ids: readonly string[], noun: string): NotFoundError {
  if (unmatched_ids.length === 0) {
    return new NotFoundError(`No ${noun} IDs were given; omit the list to restore every ${noun}`);
  }
  const quoted = unmatched_ids.map((id) => `"${id}"`).join(', ');
  return new NotFoundError(`No ${noun} in the snapshot matches ${quoted}`);
}
