import { describe, expect, it } from 'vitest';
import type { TenantContext } from '@wisecom/atlas-types';
import type { DriveManifestEntry } from '@/drive-ports';
import {
  load_drive_chain_entries,
  restorable_entries,
  type DriveChainManifest,
  type DriveManifestLookup,
} from '@/shared/snapshot-chain/manifest-chain';
import type { DriveChainEntry } from '@/shared/snapshot-chain/snapshot-chain-fold';

/**
 * Issue #1169: OneDrive and SharePoint restores and saves fold a chain one manifest at a time. They
 * must select exactly what they selected when the whole chain was in memory, in the same order.
 */

const CHAINS = 300;

/** A small deterministic generator, so a failing chain can be named by its seed. */
function random_below(seed: number): (limit: number) => number {
  let state = seed * 2_654_435_761 + 1;
  return (limit) => {
    state = (Math.imul(state ^ (state >>> 15), 2_246_822_519) + 1) >>> 0;
    return (state >>> 8) % limit;
  };
}

function generated_entry(below: (limit: number) => number, run: number): DriveManifestEntry {
  const change = (['created', 'updated', 'deleted'] as const)[below(3)]!;
  const file_id = `file-${below(12)}`;
  return {
    file_id,
    drive_id: 'drive-1',
    file_name: file_id,
    parent_path: '/',
    size_bytes: 1,
    backup_at: '2026-01-01T00:00:00.000Z',
    change_type: change,
    ...(change !== 'deleted' && { storage_key: `data/${file_id}-${run}`, checksum: 'c' }),
    ...(below(6) === 0 && { kind: 'folder' as const }),
  };
}

/** Runs at growing times, some taken at the same instant, in the order a listing returns them. */
function generated_manifests(seed: number): DriveChainManifest[] {
  const below = random_below(seed);
  let time = Date.UTC(2026, 0, 1);
  return Array.from({ length: 2 + below(9) }, (_, run) => {
    if (below(5) > 0) time += 1 + below(1_000);
    return {
      snapshot_id: `od-snap-${time}-${run}`,
      created_at: new Date(time),
      entries: Array.from({ length: below(7) }, () => generated_entry(below, run)),
    };
  });
}

/** How a snapshot was resolved up to 7.6: every manifest of its chain read first, then folded. */
function resolve_from_whole_chain(
  all: readonly DriveChainManifest[],
  target: DriveChainManifest,
): DriveChainEntry<DriveManifestEntry>[] {
  const cutoff = target.created_at.getTime();
  const older = all.filter(
    (m) => m.snapshot_id !== target.snapshot_id && m.created_at.getTime() <= cutoff,
  );
  older.sort((a, b) => b.created_at.getTime() - a.created_at.getTime());
  const newest = new Map<string, DriveChainEntry<DriveManifestEntry>>();
  for (const { snapshot_id, entries } of [target, ...older]) {
    for (const entry of entries) {
      if (!newest.has(entry.file_id)) newest.set(entry.file_id, { snapshot_id, entry });
    }
  }
  return [...newest.values()];
}

function lookup_of(
  manifests: readonly DriveChainManifest[],
): DriveManifestLookup<DriveChainManifest> {
  return {
    workload: 'Drive',
    find_by_snapshot: async (_ctx, _owner, id) => manifests.find((m) => m.snapshot_id === id),
    list_snapshot_summaries: async () => ({
      summaries: manifests.map((m) => ({
        snapshot_id: m.snapshot_id,
        created_at: m.created_at,
        manifest_key: m.snapshot_id,
        entry_count: m.entries.length,
        total_size_bytes: 0,
      })),
      unreadable_keys: [],
    }),
    read_manifest_at: async (_ctx, key) => manifests.find((m) => m.snapshot_id === key),
  };
}

describe('resolving a drive chain one manifest at a time (issue #1169)', () => {
  it('selects at every snapshot what the whole chain in memory did', async () => {
    for (let seed = 1; seed <= CHAINS; seed++) {
      const manifests = generated_manifests(seed);
      for (const target of manifests) {
        const { entries } = await load_drive_chain_entries(
          lookup_of(manifests),
          {} as TenantContext,
          'owner',
          target.snapshot_id,
        );

        const expected = resolve_from_whole_chain(manifests, target);
        const where = `seed ${seed}, ${target.snapshot_id}`;
        expect(entries, where).toEqual(expected);
        expect(restorable_entries(entries), where).toEqual(restorable_entries(expected));
      }
    }
  });
});
