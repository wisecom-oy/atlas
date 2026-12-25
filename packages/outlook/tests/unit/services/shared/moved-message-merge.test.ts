import { describe, expect, it } from 'vitest';
import type { MailFolder, Manifest, ManifestEntry } from '@wisecom/atlas-types';
import { fold_outlook_baseline } from '@/services/retention/baseline-fold';
import { find_indexed_message } from '@/services/shared/manifest-chain';
import { merge_snapshot_entries } from '@/services/shared/manifest-entry-merger';

/** Issue #1156: which removal hides which entry of a message that was in more than one folder. */

const FOLDERS = ['inbox', 'archive'];

function entry(object_id: string, folder_id?: string): ManifestEntry {
  return {
    object_id,
    storage_key: `data/o/${object_id}-${folder_id}`,
    checksum: object_id,
    size_bytes: 1,
    ...(folder_id && { folder_id }),
  };
}

function folders(ids: readonly string[]): MailFolder[] {
  return ids.map((folder_id) => ({
    folder_id,
    display_name: folder_id,
    folder_path: folder_id,
    total_item_count: 0,
  }));
}

/** A manifest of a run that selected both folders and left them at the links with these numbers. */
function run(
  day: number,
  links: Record<string, number>,
  entries: ManifestEntry[],
  extra: Partial<Manifest> = {},
): Manifest {
  return {
    id: `id-${day}`,
    tenant_id: 't',
    owner_id: 'o',
    snapshot_id: `s${day}`,
    created_at: new Date(Date.UTC(2026, 0, day)),
    total_objects: entries.length,
    total_size_bytes: entries.length,
    delta_links: Object.fromEntries(Object.entries(links).map(([id, n]) => [id, `${id}/${n}`])),
    folders: folders(FOLDERS),
    entries,
    ...extra,
  };
}

function places(manifests: readonly Manifest[], older: readonly Manifest[] = []): string[] {
  return merge_snapshot_entries(manifests, older).map((e) => `${e.object_id}@${e.folder_id}`);
}

const FIRST = run(1, { inbox: 1, archive: 1 }, [entry('m', 'inbox')]);
/** A partial run: it saved the archive's link and kept the inbox's, whose removal it withheld. */
const PARTIAL = run(2, { inbox: 1, archive: 2 }, [entry('m', 'archive')]);

describe('a removal that names its folder', () => {
  const recorded = { unfinished_folder_ids: [] };
  const removed_from = (folder_id?: string): Partial<Manifest> => ({
    ...recorded,
    removed_object_ids: ['m'],
    removed_object_runs: [{ count: 1, folder_id }],
  });
  const first = { ...FIRST, ...recorded };
  const partial = { ...PARTIAL, ...recorded };

  it('hides the entry of its own folder only', () => {
    const from = (folder_id?: string) =>
      run(3, { inbox: 2, archive: 3 }, [], removed_from(folder_id));

    expect(places([from('inbox'), partial, first])).toEqual(['m@archive']);
    expect(places([from('archive'), partial, first])).toEqual([]);
  });

  it('hides the message everywhere when it names the whole mailbox', () => {
    const gone = run(3, { inbox: 2, archive: 3 }, [], removed_from());

    expect(places([gone, partial, first])).toEqual([]);
  });

  it('does not bring back the entry of the folder the message left', () => {
    const deleted = run(4, { inbox: 2, archive: 3 }, [], removed_from('archive'));
    const moved = run(3, { inbox: 2, archive: 2 }, [], removed_from('inbox'));

    expect(places([deleted, moved, partial, first])).toEqual([]);
  });

  it('hides an entry whose folder link was not saved, since the next run would list it again', () => {
    const unfinished = { ...PARTIAL, unfinished_folder_ids: ['archive'] };
    const next = run(3, { inbox: 2, archive: 3 }, [], removed_from('inbox'));

    expect(places([next, unfinished, first])).toEqual([]);
  });

  it('hides an entry recorded without a folder', () => {
    const next = run(3, { inbox: 2 }, [], removed_from('inbox'));

    expect(places([next, { ...first, entries: [entry('m')] }])).toEqual([]);
  });
});

describe('a removal written without its folder, as in every chain before #1156', () => {
  const removal = { removed_object_ids: ['m'] };

  it('leaves a message whose old folder was the one read on after the move', () => {
    const complete = run(3, { inbox: 2, archive: 3 }, [], removal);

    expect(places([complete, PARTIAL, FIRST])).toEqual(['m@archive']);
  });

  it('hides a message removed by both its folders', () => {
    const both = run(3, { inbox: 2, archive: 3 }, [], { removed_object_ids: ['m', 'm'] });

    expect(places([both, PARTIAL, FIRST])).toEqual([]);
  });

  it('hides a message whose old folder had reported it gone already (#512)', () => {
    const complete = run(3, { inbox: 2, archive: 3 }, [], removal);
    const deleted = run(4, { inbox: 2, archive: 4 }, [], removal);

    expect(places([deleted, complete, PARTIAL, FIRST])).toEqual([]);
  });

  it('hides a message that never moved (#512)', () => {
    expect(places([run(2, { inbox: 2, archive: 1 }, [], removal), FIRST])).toEqual([]);
  });

  it('hides a message when a filtered run may have dropped the report of its new folder', () => {
    const filtered = run(3, { inbox: 1, archive: 3 }, [], { folders: folders(['archive']) });
    const complete = run(4, { inbox: 2, archive: 4 }, [], removal);

    expect(places([complete, filtered, PARTIAL, FIRST])).toEqual([]);
  });

  it('hides a message when the older manifest does not name its folder', () => {
    const first = { ...FIRST, entries: [entry('m')] };
    const complete = run(3, { inbox: 2, archive: 3 }, [], removal);

    expect(places([complete, PARTIAL, first])).toEqual([]);
  });

  it('takes the move from a manifest that a date range left out', () => {
    const complete = run(3, { inbox: 2, archive: 3 }, [], removal);

    expect(places([complete, PARTIAL], [FIRST])).toEqual(['m@archive']);
  });

  it('keeps an open move through a prune, so the next removal still reads the same', () => {
    const baseline = fold_outlook_baseline([PARTIAL, FIRST]);
    const complete = run(3, { inbox: 2, archive: 3 }, [], removal);
    const deleted = run(4, { inbox: 2, archive: 4 }, [], removal);

    expect(baseline.open_locations?.awaited_removals).toEqual([
      { folder_id: 'inbox', object_ids: ['m'] },
    ]);
    expect(places([complete, baseline])).toEqual(['m@archive']);
    expect(places([deleted, complete, baseline])).toEqual([]);
  });
});

describe('a message recorded twice in one run', () => {
  const twice = run(1, { inbox: 1, archive: 1 }, [entry('m', 'inbox'), entry('m', 'archive')]);

  it('is in the folder read last, for the merge and for a message index alike', () => {
    expect(places([twice])).toEqual(['m@archive']);
    expect(find_indexed_message(twice, 1)?.folder_id).toBe('archive');
  });
});
