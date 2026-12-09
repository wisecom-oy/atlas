import { randomBytes } from 'node:crypto';

/** How a workload keys a manifest entry: the item it records and the container it lives in. */
export interface EntryAccessors<E> {
  readonly id_of: (entry: E) => string;
  readonly container_of: (entry: E) => string;
}

/** How a workload compares two manifest entries of the same item. */
export interface EntryChangeRules<E> extends EntryAccessors<E> {
  readonly storage_key_of: (entry: E) => string;
  /** Whether both entries point at the same side objects: attachments, a photo. */
  readonly same_side_objects: (prior: E, entry: E) => boolean;
  /**
   * Whether an unchanged entry now records different metadata the previous snapshot lacks, such
   * as Calendar's schedule fields. Omitted, no entry is ever refreshed.
   */
  readonly is_refreshed?: ((prior: E, entry: E) => boolean) | undefined;
}

/** Counts of items added or changed, of items that disappeared, and of refreshed entries. */
export interface EntryChangeCounts {
  readonly changed: number;
  readonly removed: number;
  /** Unchanged items whose entry records different metadata; they still make the snapshot differ. */
  readonly refreshed: number;
}

function is_unchanged<E>(rules: EntryChangeRules<E>, prior: E | undefined, entry: E): boolean {
  return (
    prior !== undefined &&
    rules.container_of(prior) === rules.container_of(entry) &&
    rules.storage_key_of(prior) === rules.storage_key_of(entry) &&
    rules.same_side_objects(prior, entry)
  );
}

/** Compares final entries with the previous snapshot's entries, by item id. */
export function compare_full_snapshot_entries<E>(
  rules: EntryChangeRules<E>,
  previous: readonly E[],
  entries: readonly E[],
): EntryChangeCounts {
  const prior_by_id = new Map<string, E>(previous.map((entry) => [rules.id_of(entry), entry]));
  const current_ids = new Set(entries.map(rules.id_of));
  let changed = 0;
  let refreshed = 0;
  for (const entry of entries) {
    const prior = prior_by_id.get(rules.id_of(entry));
    if (!is_unchanged(rules, prior, entry)) changed += 1;
    else if (prior !== undefined && rules.is_refreshed?.(prior, entry) === true) refreshed += 1;
  }
  let removed = 0;
  for (const id of prior_by_id.keys()) {
    if (!current_ids.has(id)) removed += 1;
  }
  return { changed, removed, refreshed };
}

/** Whether the container list differs from the previous snapshot's; no previous snapshot means no difference. */
export function full_snapshot_containers_differ<R>(
  previous: readonly R[] | undefined,
  containers: readonly R[],
): boolean {
  if (previous === undefined) return false;
  return JSON.stringify(previous) !== JSON.stringify(containers);
}

/** Builds a snapshot id of the form `<prefix><ms>-<hex>`, such as `ct-snap-<ms>-<hex>`. */
export function new_full_snapshot_id(prefix: string, now_ms: number): string {
  return `${prefix}${now_ms}-${randomBytes(3).toString('hex')}`;
}
