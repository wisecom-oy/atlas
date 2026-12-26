import { describe, expect, it } from 'vitest';
import {
  UnreadableObjectsError,
  type MailFolder,
  type Manifest,
  type ManifestEntry,
} from '@wisecom/atlas-types';
import { in_memory_tenant_context } from '@wisecom/atlas-types/testing/tenant-context/in-memory-tenant-context';
import { summarize_outlook_manifest } from '@/adapters/outlook-snapshot-summary-layout';
import {
  find_unreported_deletions,
  type CompleteRunReads,
} from '@/services/backup/full-read-comparison';
import { fold_outlook_baseline } from '@/services/retention/baseline-fold';

const INBOX = folder('inbox');
const ARCHIVE = folder('archive');

function folder(folder_id: string, extra: Partial<MailFolder> = {}): MailFolder {
  return {
    folder_id,
    display_name: folder_id,
    folder_path: folder_id,
    total_item_count: 0,
    ...extra,
  };
}

function entry(object_id: string, folder_id?: string, recoverable_items?: true): ManifestEntry {
  return {
    object_id,
    storage_key: object_id,
    checksum: object_id,
    size_bytes: 1,
    ...(folder_id && { folder_id }),
    ...(recoverable_items && { recoverable_items }),
  };
}

function on_day(day: number): Date {
  return new Date(Date.UTC(2026, 0, day));
}

function snapshot(day: number, entries: ManifestEntry[]): Manifest {
  return {
    id: `id-${day}`,
    tenant_id: 't',
    owner_id: 'o',
    snapshot_id: `s${day}`,
    created_at: on_day(day),
    total_objects: entries.length,
    total_size_bytes: entries.length,
    delta_links: {},
    unfinished_folder_ids: [],
    entries,
  };
}

/** Compares a run with a chain given newest first; reads of the `damaged` snapshots fail. */
async function compared(
  chain: readonly Manifest[],
  run: Partial<CompleteRunReads> & { readonly full?: readonly string[] },
  damaged: readonly string[] = [],
) {
  const reads: string[] = [];
  const removals = await find_unreported_deletions(
    {
      ctx: in_memory_tenant_context().ctx,
      owner_id: 'o',
      rows: chain.map((manifest) => summarize_outlook_manifest(manifest, manifest.snapshot_id)),
      read_manifest: async (_ctx, key) => {
        reads.push(key);
        if (damaged.includes(key)) throw new UnreadableObjectsError('damaged', [key]);
        return chain.find((manifest) => manifest.snapshot_id === key);
      },
    },
    {
      folders: [INBOX, ARCHIVE],
      entries: [],
      folders_read_in_full: new Set(run.full ?? []),
      uncompared_full_reads: {},
      ...run,
    },
  );
  return { ...removals, reads };
}

const EVERYTHING = ['inbox', 'archive'];

describe('find_unreported_deletions (#1165)', () => {
  it('reads no manifest when no folder was read in full', async () => {
    const result = await compared([snapshot(1, [entry('a', 'inbox')])], {});

    expect(result).toEqual({ object_ids: [], runs: [], reads: [] });
  });

  it('names the folder each missing message was in, and only of folders read in full', async () => {
    const chain = [snapshot(1, [entry('a', 'inbox'), entry('b', 'archive'), entry('c', 'inbox')])];

    const all = await compared(chain, { full: EVERYTHING, entries: [entry('c', 'inbox')] });
    const inbox_only = await compared(chain, { full: ['inbox'] });

    expect(all.object_ids).toEqual(['a', 'b']);
    expect(all.runs).toEqual([
      { count: 1, folder_id: 'inbox' },
      { count: 1, folder_id: 'archive' },
    ]);
    expect(inbox_only.object_ids).toEqual(['a', 'c']);
  });

  it('leaves a message the run listed in another folder', async () => {
    const chain = [snapshot(1, [entry('a', 'inbox')])];

    const result = await compared(chain, { full: EVERYTHING, entries: [entry('a', 'archive')] });

    expect(result.object_ids).toEqual([]);
  });

  it('compares an earlier full read with the messages stored before it', async () => {
    const chain = [snapshot(3, [entry('new', 'inbox')]), snapshot(1, [entry('old', 'inbox')])];

    const result = await compared(chain, {
      uncompared_full_reads: { inbox: on_day(3).toISOString() },
    });

    expect(result.object_ids).toEqual(['old']);
  });

  it('leaves Recoverable Items alone unless the run read them', async () => {
    const chain = [snapshot(1, [entry('a', 'dumpster', true), entry('b', 'purged-folder')])];
    const dumpster = folder('dumpster', { is_recoverable_items: true });

    const without = await compared(chain, { full: EVERYTHING });
    const with_them = await compared(chain, {
      folders: [INBOX, ARCHIVE, dumpster],
      full: [...EVERYTHING, 'dumpster'],
    });

    expect(without.object_ids).toEqual(['b']);
    expect(with_them.object_ids).toEqual(['a', 'b']);
  });

  it('records a message of an unknown folder as gone from the mailbox only when all was read', async () => {
    const chain = [snapshot(1, [entry('a')])];

    expect((await compared(chain, { full: ['inbox'] })).object_ids).toEqual([]);
    expect((await compared(chain, { full: EVERYTHING })).runs).toEqual([{ count: 1 }]);
  });

  it('skips a damaged manifest and stops at a baseline', async () => {
    const oldest = snapshot(1, [entry('a', 'inbox')]);
    const baseline = fold_outlook_baseline([snapshot(2, [entry('b', 'inbox')]), oldest]);
    const chain = [snapshot(3, [entry('c', 'inbox')]), baseline, oldest];

    const result = await compared(chain, { full: EVERYTHING }, ['s3']);

    expect(result.object_ids.sort()).toEqual(['a', 'b']);
    expect(result.reads).toEqual(['s3', 's2']);
  });
});
