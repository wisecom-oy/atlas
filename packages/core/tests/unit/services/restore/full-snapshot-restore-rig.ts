import { vi } from 'vitest';
import type { OperationProgressEvent } from '@wisecom/atlas-types';
import type {
  FullSnapshotRestoreEntrySteps,
  FullSnapshotRestoreRun,
  FullSnapshotRestoreTarget,
  RestoreContainerMapping,
} from '@/services/restore/full-snapshot-restore-target';

/** A neutral workload: items live in boxes, as events live in calendars. */
export interface Item {
  readonly item_id: string;
  readonly box_id: string;
  readonly title: string;
}

export interface Box {
  readonly box_id: string;
}

export interface ItemManifest {
  readonly boxes: readonly Box[];
  readonly entries: readonly Item[];
}

/** What a target box holds: the source ids already restored there. */
export type BoxIndex = Set<string>;

export type ItemOutcome =
  { readonly status: 'skipped' } | { readonly status: 'restored'; readonly missing?: string };

export type ItemTarget = FullSnapshotRestoreTarget<ItemManifest, Item, Box, BoxIndex, ItemOutcome>;

/** The fake target with spies on the calls a test inspects. */
export interface ItemRig {
  readonly target: ItemTarget;
  readonly steps: FullSnapshotRestoreEntrySteps<Item, BoxIndex, ItemOutcome>;
  readonly find_manifest: ReturnType<typeof vi.fn>;
  readonly map_containers: ReturnType<typeof vi.fn>;
  readonly containers_holding: ReturnType<typeof vi.fn>;
  readonly list_existing: ReturnType<typeof vi.fn>;
  readonly restore_entry: ReturnType<typeof vi.fn>;
  readonly runs: FullSnapshotRestoreRun<ItemManifest>[];
}

export function item(item_id: string, box_id = 'box-a', title = item_id): Item {
  return { item_id, box_id, title };
}

export function manifest_of(entries: readonly Item[]): ItemManifest {
  const boxes = [...new Set(entries.map((entry) => entry.box_id))].map((box_id) => ({ box_id }));
  return { boxes, entries };
}

/** Maps every box onto `target-<box>`, creating none. */
export function identity_mapping(boxes: readonly Box[]): RestoreContainerMapping {
  return {
    target_by_source: new Map(boxes.map((box) => [box.box_id, `target-${box.box_id}`])),
    created: 0,
    errors: [],
  };
}

/**
 * Builds the fake target. An item is restored unless its box already holds it; `title: 'broken'`
 * fails its write, and `title: 'partial'` restores it with a missing part.
 */
export function item_rig(manifest: ItemManifest | undefined): ItemRig {
  const runs: FullSnapshotRestoreRun<ItemManifest>[] = [];
  const find_manifest = vi.fn().mockResolvedValue(manifest);
  const containers_holding = vi.fn((boxes: readonly Box[], selected: readonly Item[]) =>
    boxes.filter((box) => selected.some((entry) => entry.box_id === box.box_id)),
  );
  const map_containers = vi.fn((_target_mailbox: unknown, boxes: readonly Box[]) =>
    Promise.resolve(identity_mapping(boxes)),
  );
  const list_existing = vi.fn((_box_id: string) => Promise.resolve<BoxIndex>(new Set()));
  const restore_entry = vi.fn(
    (entry: Item, _box_id: string, existing: BoxIndex): Promise<ItemOutcome> => {
      if (entry.title === 'broken') return Promise.reject(new Error('write refused'));
      if (existing.has(entry.item_id)) return Promise.resolve({ status: 'skipped' });
      existing.add(entry.item_id);
      if (entry.title === 'partial') return Promise.resolve({ status: 'restored', missing: 'x' });
      return Promise.resolve({ status: 'restored' });
    },
  );
  const steps: FullSnapshotRestoreEntrySteps<Item, BoxIndex, ItemOutcome> = {
    container_of: (entry) => entry.box_id,
    list_existing,
    restore_entry,
    describe_entry: (entry) => `Item ${entry.item_id}`,
    partial_error_lines: (entry, outcome) =>
      outcome.status === 'restored' && outcome.missing !== undefined
        ? [`Item ${entry.item_id} restored without ${outcome.missing}`]
        : [],
  };
  const target: ItemTarget = {
    names: { workload: 'calendar', item: 'item', items: 'items', container: 'box' },
    selector: { id_of: (entry) => entry.item_id, noun: 'item' },
    find_manifest,
    containers_of: (found) => found.boxes,
    containers_holding,
    map_containers,
    build_entry_steps: (run) => {
      runs.push(run);
      return steps;
    },
  };
  return {
    target,
    steps,
    find_manifest,
    map_containers,
    containers_holding,
    list_existing,
    restore_entry,
    runs,
  };
}

/** The phases a run reported, in order. */
export function phases_of(events: readonly OperationProgressEvent[]): string[] {
  return events.map((event) => event.phase);
}
