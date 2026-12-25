import type {
  MailFolder,
  Manifest,
  ManifestEntry,
  OpenMessageLocations,
} from '@wisecom/atlas-types';
import { SnapshotChainMerge } from '@/services/shared/snapshot-chain-merge';

/**
 * Folds an Outlook baseline's chain one manifest at a time, newest first, so the older manifests
 * never all sit in memory together.
 *
 * The result is the baseline snapshot as its restore saw it: `merge_snapshot_entries` over the
 * chain, written as one self-sufficient manifest under the baseline's snapshot id. Its removals are
 * the baseline's own plus every message an older manifest holds that the fold hides. Those hide the
 * same messages in any older manifest that outlives the prune, because Object Lock retains it, so
 * the chain reads the same with or without it. Removals older manifests recorded are not carried:
 * they only hid entries of manifests the prune removes, and those entries are covered above.
 *
 * The fold already says where every message was, so all of the baseline's removals cover the whole
 * mailbox. What it cannot settle, `open_locations` keeps for the newer snapshots (issue #1156).
 */
export class OutlookBaselineFold {
  private readonly _chain = new SnapshotChainMerge();
  private readonly _folders = new Map<string, MailFolder>();
  private _target: Manifest | undefined;
  private _has_older = false;

  /** Adds the next manifest of the chain: the baseline first, then each older one. */
  add(manifest: Manifest): void {
    if (this._target === undefined) this._target = manifest;
    else this._has_older = true;
    this._chain.add(manifest);
    for (const folder of manifest.folders ?? []) {
      if (!this._folders.has(folder.folder_id)) this._folders.set(folder.folder_id, folder);
    }
  }

  /** The folded baseline, or the target as it is when there was nothing older to fold in. */
  result(): Manifest {
    const target = this._target;
    if (target === undefined) throw new Error('An Outlook baseline fold needs the baseline first');
    if (!this._has_older) return target;
    const entries = this._chain.entries();
    const removed = union_in_order(target.removed_object_ids ?? [], this._chain.hidden_ids());
    const folders = [...this._folders.values()];
    const open_locations = this._chain.open_locations(new Set(this._folders.keys()));
    const baseline: Manifest = {
      ...target,
      total_objects: Math.max(target.total_objects, entries.length),
      total_size_bytes: total_size_of(entries),
      unfinished_folder_ids: [],
      entries,
    };
    return with_optional_lists(baseline, folders, removed, open_locations);
  }
}

/** Folds a whole chain at once, newest first; the first manifest is the baseline. */
export function fold_outlook_baseline(chain: readonly Manifest[]): Manifest {
  const fold = new OutlookBaselineFold();
  for (const manifest of chain) fold.add(manifest);
  return fold.result();
}

/** Whether the stored baseline already holds what the fold produced, so no write is needed. */
export function outlook_baseline_matches(stored: Manifest, folded: Manifest): boolean {
  return (
    JSON.stringify(comparable_outlook_fields(stored)) ===
    JSON.stringify(comparable_outlook_fields(folded))
  );
}

function comparable_outlook_fields(manifest: Manifest): unknown {
  return [
    manifest.entries,
    manifest.removed_object_ids ?? [],
    manifest.removed_object_runs ?? [],
    manifest.open_locations ?? {},
    manifest.folders ?? [],
    manifest.total_objects,
    manifest.total_size_bytes,
  ];
}

/** Sets or drops the lists a manifest omits when empty. */
function with_optional_lists(
  baseline: Manifest,
  folders: MailFolder[],
  removed: string[],
  open_locations: OpenMessageLocations,
): Manifest {
  const {
    folders: _folders,
    removed_object_ids: _removed_ids,
    removed_object_runs: _removed_runs,
    open_locations: _open_locations,
    ...rest
  } = baseline;
  return {
    ...rest,
    ...(folders.length > 0 && { folders }),
    ...(removed.length > 0 && {
      removed_object_ids: removed,
      removed_object_runs: [{ count: removed.length }],
    }),
    open_locations,
  };
}

function union_in_order(first: readonly string[], second: readonly string[]): string[] {
  return [...new Set([...first, ...second])];
}

/** Message plus attachment bytes, as the backup computes a manifest's `total_size_bytes`. */
function total_size_of(entries: readonly ManifestEntry[]): number {
  let total = 0;
  for (const entry of entries) {
    total += entry.size_bytes;
    for (const attachment of entry.attachments ?? []) total += attachment.size_bytes;
  }
  return total;
}
