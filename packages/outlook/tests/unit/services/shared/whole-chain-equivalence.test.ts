import { describe, expect, it, vi } from 'vitest';
import type {
  MailboxConnector,
  Manifest,
  ManifestEntry,
  ManifestRepository,
  RemovedObjectRun,
  TenantContext,
} from '@wisecom/atlas-types';
import { outlook_stub_chain_reads } from '@wisecom/atlas-types/testing/snapshot-manifests/stub-outlook-manifest-chain';
import { resolve_mailbox_entries } from '@/services/shared/mailbox-entry-resolver';
import { resolve_snapshot_entries } from '@/services/shared/snapshot-entry-resolver';
import {
  select_mailbox_from_whole_chain,
  select_snapshot_from_whole_chain,
} from './whole-chain-selection.fixtures';

/**
 * Issue #1169: restore and save fold a chain one manifest at a time. They must select exactly what
 * they selected when the whole chain was in memory, in the same order and with the same folders.
 */

const CHAINS = 300;
const FOLDERS = ['f1', 'f2', 'f3'];
const OWNER = 'aaaaaaaa-0000-4000-8000-000000000001';
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** A small deterministic generator, so a failing chain can be named by its seed. */
function random_below(seed: number): (limit: number) => number {
  let state = seed * 2_654_435_761 + 1;
  return (limit) => {
    state = (Math.imul(state ^ (state >>> 15), 2_246_822_519) + 1) >>> 0;
    return (state >>> 8) % limit;
  };
}

type Below = (limit: number) => number;

function pick(below: Below, count: number): string[] {
  return Array.from({ length: count }, () => `m${below(6)}`);
}

function generated_entry(below: Below, object_id: string, run: number): ManifestEntry {
  return {
    object_id,
    storage_key: `data/${OWNER}/${object_id}-${run}-${below(1000)}`,
    checksum: 'c',
    size_bytes: 1,
    ...(below(8) > 0 && { folder_id: FOLDERS[below(FOLDERS.length)]! }),
  };
}

/** Removals with their folder, without it, or gone from the whole mailbox. */
function generated_removals(below: Below): Partial<Manifest> {
  const removed_object_ids = pick(below, below(4));
  if (below(2) === 0) return { removed_object_ids };
  const removed_object_runs = removed_object_ids.map((): RemovedObjectRun => ({
    count: 1,
    ...(below(4) > 0 && { folder_id: FOLDERS[below(FOLDERS.length)]! }),
  }));
  return { removed_object_ids, removed_object_runs };
}

/** Runs hours apart, some taken at the same instant, with any mix of what manifests can record. */
function generated_manifests(seed: number): Manifest[] {
  const below = random_below(seed);
  let time = Date.UTC(2026, 0, 1);
  return Array.from({ length: 2 + below(9) }, (_, run): Manifest => {
    if (below(5) > 0) time += (1 + below(40)) * HOUR;
    const entries = pick(below, below(6)).map((id) => generated_entry(below, id, run));
    const recorded = FOLDERS.filter(() => below(3) > 0);
    return {
      id: `id-${run}`,
      tenant_id: 't',
      owner_id: OWNER,
      snapshot_id: `snap-${String(run).padStart(2, '0')}`,
      created_at: new Date(time),
      total_objects: entries.length,
      total_size_bytes: entries.length,
      delta_links: Object.fromEntries(
        FOLDERS.filter(() => below(6) > 0).map((folder_id) => [folder_id, `link-${run}`]),
      ),
      entries,
      ...generated_removals(below),
      ...(below(4) > 0 && {
        folders: recorded.map((folder_id) => ({
          folder_id,
          display_name: folder_id,
          folder_path: `path of ${folder_id} in run ${run}`,
          total_item_count: 1,
        })),
      }),
      ...(below(4) === 0 && { unfinished_folder_ids: [FOLDERS[below(FOLDERS.length)]!] }),
      ...(below(15) === 0 && {
        open_locations: {
          unfinished_object_ids: entries.slice(0, 1).map((entry) => entry.object_id),
          awaited_removals: [],
        },
      }),
    };
  });
}

function repository_of(manifests: readonly Manifest[]): ManifestRepository {
  return {
    list_by_owner: async () => [...manifests],
    find_by_snapshot: async (_ctx: TenantContext, id: string) =>
      manifests.find((m) => m.snapshot_id === id),
    ...outlook_stub_chain_reads(),
  } as unknown as ManifestRepository;
}

const CTX = {} as TenantContext;
const CONNECTOR = { list_mail_folders: vi.fn() } as unknown as MailboxConnector;

describe('selecting messages one manifest at a time (issue #1169)', () => {
  it('selects at every snapshot what the whole chain in memory did', async () => {
    for (let seed = 1; seed <= CHAINS; seed++) {
      const manifests = generated_manifests(seed);
      for (const { snapshot_id } of manifests) {
        const source = { tenant_id: 't', snapshot_id };
        const repository = repository_of(manifests);

        const selected = await resolve_snapshot_entries(CTX, repository, CONNECTOR, source, {});

        const expected = select_snapshot_from_whole_chain(manifests, snapshot_id);
        const where = `seed ${seed}, ${snapshot_id}`;
        expect(selected.entries, where).toEqual(expected.entries);
        expect(selected.recorded_folders, where).toEqual(expected.folders);
      }
    }
  });

  it('selects from a mailbox and any date range what all its manifests in memory did', async () => {
    let selected_messages = 0;
    for (let seed = 1; seed <= CHAINS; seed++) {
      const manifests = generated_manifests(seed);
      const below = random_below(seed + CHAINS);
      const any_time = () => manifests[below(manifests.length)]!.created_at.getTime();
      const ranges = [
        {},
        { start_date: new Date(any_time()) },
        // An end date covers its whole day, so this one ends at the manifest itself.
        { end_date: new Date(any_time() - DAY + 1) },
        { start_date: new Date(any_time()), end_date: new Date(any_time() - DAY + 1) },
      ];
      for (const range of ranges) {
        const mailbox = { tenant_id: 't', owner_id: OWNER };
        const repository = repository_of(manifests);

        const selected = await resolve_mailbox_entries(CTX, repository, CONNECTOR, mailbox, range);

        const expected = select_mailbox_from_whole_chain(manifests, range);
        const where = `seed ${seed}, ${JSON.stringify(range)}`;
        expect(selected.snapshot_count, where).toBe(expected.snapshot_count);
        expect(selected.entries, where).toEqual(expected.entries);
        // The range's folders come first, and only the first record of a folder counts.
        const first_records = new Map<string, unknown>();
        for (const folder of selected.recorded_folders) {
          if (!first_records.has(folder.folder_id)) first_records.set(folder.folder_id, folder);
        }
        expect([...first_records.values()], where).toEqual(expected.folders);
        selected_messages += selected.entries.length;
      }
    }
    expect(selected_messages).toBeGreaterThan(CHAINS);
  });
});
