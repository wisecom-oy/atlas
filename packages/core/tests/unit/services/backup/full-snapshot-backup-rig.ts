import { vi } from 'vitest';
import type { BackupProgressReporter, LatestReadableManifest } from '@wisecom/atlas-types';
import type {
  FullSnapshotBackupTally,
  FullSnapshotBackupTarget,
  FullSnapshotManifestInput,
} from '@/services/backup/full-snapshot-backup-target';
import type {
  ContainerLoopNames,
  ContainerLoopSteps,
  ContainerSyncResult,
} from '@/services/backup/full-snapshot-container-loop';
import type { EntryChangeRules } from '@/services/backup/full-snapshot-entry-changes';

/** A neutral workload: items live in boxes, as events live in calendars. */
export interface Item {
  readonly item_id: string;
  readonly box_id: string;
  readonly storage_key: string;
  readonly side_key?: string;
  readonly note?: string;
}

export interface Box {
  readonly id: string;
  readonly display_name: string;
  readonly writable?: boolean;
}

export interface BoxRecord {
  readonly box_id: string;
  readonly display_name: string;
}

export interface ItemManifest {
  readonly snapshot_id: string;
  readonly boxes: readonly BoxRecord[];
  readonly entries: readonly Item[];
}

export interface ItemCursor {
  readonly mailbox_id: string;
  readonly links: Record<string, string>;
  readonly snapshot_id?: string;
}

/** The tally the fake target's summary passes straight through. */
export type ItemSummary = FullSnapshotBackupTally<Box> | 'empty';

export type ItemTarget = FullSnapshotBackupTarget<
  ItemManifest,
  Item,
  Box,
  BoxRecord,
  ItemCursor,
  ItemSummary
>;

export const ITEM_NAMES: ContainerLoopNames = {
  workload: 'calendar',
  container_label: 'Box',
  item_noun: 'item',
};

export const ITEM_RULES: EntryChangeRules<Item> = {
  id_of: (entry) => entry.item_id,
  container_of: (entry) => entry.box_id,
  storage_key_of: (entry) => entry.storage_key,
  same_side_objects: (prior, entry) => prior.side_key === entry.side_key,
};

export function item(item_id: string, box_id = 'box-a', storage_key = `k-${item_id}`): Item {
  return { item_id, box_id, storage_key };
}

export function box(id: string, writable = true): Box {
  return { id, display_name: `Box ${id}`, writable };
}

/** A complete sync of one box. */
export function synced(
  entries: readonly Item[],
  extra: Partial<Extract<ContainerSyncResult<Item>, { complete: true }>> = {},
): ContainerSyncResult<Item> {
  return {
    complete: true,
    entries,
    delta_link: 'link-new',
    objects_stored: entries.length,
    errors: [],
    ...extra,
  };
}

/** A reporter that records each call as `method:arg,arg`. */
export function recording_reporter(): {
  readonly reporter: BackupProgressReporter;
  readonly calls: string[];
} {
  const calls: string[] = [];
  const reporter = new Proxy(
    {},
    {
      get:
        (_target, method: string) =>
        (...args: unknown[]): void => {
          calls.push(`${method}:${args.join(',')}`);
        },
    },
  ) as BackupProgressReporter;
  return { reporter, calls };
}

/** A loop step over a scripted sync: each box returns what `results` holds for it. */
export function scripted_steps(
  results: Record<string, ContainerSyncResult<Item> | Error>,
): ContainerLoopSteps<Box, Item> & { readonly sync: ReturnType<typeof vi.fn> } {
  const sync = vi.fn((container: Box) => {
    const result = results[container.id] ?? synced([]);
    return result instanceof Error ? Promise.reject(result) : Promise.resolve(result);
  });
  return { sync };
}

/** The store the fake target writes to, with everything it saved. */
export interface ItemStore {
  latest: LatestReadableManifest<ItemManifest>;
  cursor: ItemCursor | undefined;
  readonly saved_manifests: ItemManifest[];
  readonly saved_cursors: ItemCursor[];
  readonly load_cursor: ReturnType<typeof vi.fn<() => Promise<ItemCursor | undefined>>>;
}

/**
 * Builds a fake target over `boxes`, syncing through `steps`, with read-only boxes skipped. Each
 * save is also noted in `journal`, so a test can order it against the lease's own events.
 */
export function item_target(
  boxes: readonly Box[],
  steps: ContainerLoopSteps<Box, Item>,
  journal: string[] = [],
): { readonly target: ItemTarget; readonly store: ItemStore } {
  const store: ItemStore = {
    latest: { manifest: undefined, unreadable_keys: [] },
    cursor: undefined,
    saved_manifests: [],
    saved_cursors: [],
    load_cursor: vi.fn<() => Promise<ItemCursor | undefined>>(() => Promise.resolve(store.cursor)),
  };
  const target: ItemTarget = {
    names: ITEM_NAMES,
    store: {
      load_cursor: store.load_cursor,
      links_of: (cursor) => cursor.links,
      snapshot_id_of: (cursor) => cursor.snapshot_id,
      build_cursor: ({ mailbox_id, links, head_snapshot_id }) => ({
        mailbox_id,
        links,
        ...(head_snapshot_id !== undefined ? { snapshot_id: head_snapshot_id } : {}),
      }),
      save_cursor: (_ctx, cursor) => {
        journal.push('save_cursor');
        store.saved_cursors.push(cursor);
        return Promise.resolve();
      },
      find_latest: () => Promise.resolve(store.latest),
      save_manifest: (_ctx, manifest) => {
        journal.push('save_manifest');
        store.saved_manifests.push(manifest);
        return Promise.resolve();
      },
    },
    containers: {
      list: () => Promise.resolve(boxes),
      is_backed_up: (candidate) => candidate.writable !== false,
      progress_label: (candidate) => candidate.display_name,
      record_of: (candidate) => ({ box_id: candidate.id, display_name: candidate.display_name }),
      container_records_of: (manifest) => manifest.boxes,
      record_id_of: (record) => record.box_id,
    },
    entry_changes: ITEM_RULES,
    manifest_key: (mailbox_id, snapshot_id) => `boxes/${mailbox_id}/${snapshot_id}.json`,
    content_keys_of: (entry) => [entry.storage_key, entry.side_key],
    build_loop_steps: () => steps,
    new_snapshot_id: (now_ms) => `box-snap-${now_ms}`,
    build_manifest: (input: FullSnapshotManifestInput<Item, BoxRecord>) => ({
      snapshot_id: input.snapshot_id,
      boxes: input.containers,
      entries: input.entries,
    }),
    summarize: (tally) => tally,
    empty_summary: () => 'empty',
  };
  return { target, store };
}
