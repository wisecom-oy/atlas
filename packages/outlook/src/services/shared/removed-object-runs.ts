import type { Manifest } from '@wisecom/atlas-types';

/** The scope of a removal that says a message is gone from the whole mailbox. */
export const WHOLE_MAILBOX = Symbol('whole mailbox');

/**
 * What one recorded removal covers: the folder with this ID, the whole mailbox, or `undefined`
 * for a removal written before manifests recorded its folder (issue #1156).
 */
export type RemovalScope = string | typeof WHOLE_MAILBOX | undefined;

export interface RecordedRemoval {
  readonly object_id: string;
  readonly scope: RemovalScope;
}

/** Whether a manifest records which folders its removals and entries belong to (issue #1156). */
export function records_placement(manifest: Pick<Manifest, 'unfinished_folder_ids'>): boolean {
  return manifest.unfinished_folder_ids !== undefined;
}

/** Every removal a manifest records, in stored order, each with its scope. */
export function* recorded_removals(
  manifest: Pick<Manifest, 'removed_object_ids' | 'removed_object_runs' | 'unfinished_folder_ids'>,
): Generator<RecordedRemoval> {
  const object_ids = manifest.removed_object_ids ?? [];
  let next = 0;
  for (const { count, folder_id } of manifest.removed_object_runs ?? []) {
    for (const object_id of object_ids.slice(next, next + count)) {
      yield { object_id, scope: folder_id ?? WHOLE_MAILBOX };
    }
    next += count;
  }
  // A 7.x release before the field, pruning a newer manifest, adds hidden IDs past the last run.
  const scope = records_placement(manifest) ? WHOLE_MAILBOX : undefined;
  for (const object_id of object_ids.slice(next)) yield { object_id, scope };
}
