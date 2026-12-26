import { describe, expect, it } from 'vitest';
import { stub_folder_tree_drive } from '@wisecom/atlas-types/testing/drive/stub-folder-tree-drive';
import { folder_move_harness } from './folder-moves.fixtures';

/**
 * Issue #1166: Graph's delta returns a renamed or moved folder without the items below it, so a
 * folder that crossed the border of `--folder` was never backed up, or never left the snapshot.
 */

const WORK = { folder_scope: '/Work' };

/** One scoped backup of `/Work/in.docx`, beside `/Other/a.docx` and `/Other/Deep/b.docx`. */
async function backed_up_work() {
  const h = folder_move_harness();
  const work = h.drive.add_folder('Work');
  const inside = h.drive.add_file('in.docx', work);
  const other = h.drive.add_folder('Other');
  const a = h.drive.add_file('a.docx', other);
  const deep = h.drive.add_folder('Deep', other);
  const b = h.drive.add_file('b.docx', deep);
  await h.run(WORK);
  return { h, work, inside, other, a, deep, b };
}

describe('a folder that enters the scope (#1166)', () => {
  it('is backed up with every file below it, in the run that sees the move', async () => {
    const { h, work, other, a, b } = await backed_up_work();
    h.drive.move(other, work);

    const result = await h.run(WORK);

    expect(h.live_paths()).toEqual([
      '/Work/Other/Deep/b.docx',
      '/Work/Other/a.docx',
      '/Work/in.docx',
    ]);
    expect(h.downloaded().sort()).toEqual([a, b].sort());
    expect(result.summary).toMatchObject({ healthy: true, files_stored: 2, deleted_items: 0 });
  });

  it('is backed up when a rename makes it the scoped folder', async () => {
    const h = folder_move_harness();
    const draft = h.drive.add_folder('Draft');
    h.drive.add_file('a.docx', draft);
    await h.run(WORK);
    h.drive.rename(draft, 'Work');

    await h.run(WORK);

    expect(h.live_paths()).toEqual(['/Work/a.docx']);
  });

  it('is backed up when a rename of the parent gives the scope its path', async () => {
    const h = folder_move_harness();
    const parent = h.drive.add_folder('Squad');
    h.drive.add_file('a.docx', h.drive.add_folder('Work', parent));
    await h.run({ folder_scope: '/Team/Work' });
    h.drive.rename(parent, 'Team');

    await h.run({ folder_scope: '/Team/Work' });

    expect(h.live_paths()).toEqual(['/Team/Work/a.docx']);
  });

  it('costs one full listing, and none for changes on one side of the border', async () => {
    const { h, work, other, deep } = await backed_up_work();
    const sub = h.drive.add_folder('Sub', work);
    h.drive.add_file('c.docx', sub);
    await h.run(WORK);
    h.drive.rename(sub, 'Renamed');
    h.drive.rename(deep, 'Deeper');
    await h.run(WORK);
    expect(h.drive.requested_links.slice(1)).not.toContain(undefined);
    expect(h.live_paths()).toEqual(['/Work/Renamed/c.docx', '/Work/in.docx']);

    h.drive.move(other, work);
    await h.run(WORK);
    expect(h.drive.requested_links.slice(-2)).toEqual([expect.any(String), undefined]);

    await h.run(WORK);
    expect(h.drive.requested_links.at(-1)).toBeDefined();
  });
});

describe('an item that leaves the scope (#1166)', () => {
  it('leaves the snapshot with every file below it', async () => {
    const { h, work, other } = await backed_up_work();
    const sub = h.drive.add_folder('Sub', work);
    const c = h.drive.add_file('c.docx', sub);
    await h.run(WORK);
    h.drive.move(sub, other);

    const result = await h.run(WORK);

    expect(h.live_paths()).toEqual(['/Work/in.docx']);
    expect(result.summary).toMatchObject({ healthy: true, deleted_items: 1 });
    expect(result.snapshot!.entries).toEqual([
      expect.objectContaining({ file_id: c, change_type: 'deleted', parent_path: '/Work/Sub' }),
    ]);
  });

  it('leaves the snapshot when it is a single file, and returns when it is moved back', async () => {
    const { h, work, inside, other } = await backed_up_work();
    h.drive.move(inside, other);
    await h.run(WORK);
    expect(h.live_paths()).toEqual([]);

    h.drive.move(inside, work);
    await h.run(WORK);
    expect(h.live_paths()).toEqual(['/Work/in.docx']);
  });

  it('returns with every file when the folder is moved back', async () => {
    const { h, work, other } = await backed_up_work();
    const sub = h.drive.add_folder('Sub', work);
    h.drive.add_file('c.docx', sub);
    await h.run(WORK);
    h.drive.move(sub, other);
    await h.run(WORK);
    h.drive.move(sub, work);

    await h.run(WORK);

    expect(h.live_paths()).toEqual(['/Work/Sub/c.docx', '/Work/in.docx']);
  });

  it('is recorded on the next run when the drive was interrupted', async () => {
    const { h, work, other } = await backed_up_work();
    const sub = h.drive.add_folder('Sub', work);
    h.drive.add_file('c.docx', sub);
    await h.run(WORK);
    h.drive.move(sub, other);
    h.drive.add_file('d.docx', work);
    h.drive.add_file('e.docx', work);
    await h.run({ ...WORK, should_interrupt: () => h.download_file_content.mock.calls.length > 0 });

    await h.run(WORK);

    expect(h.live_paths()).toEqual(['/Work/d.docx', '/Work/e.docx', '/Work/in.docx']);
  });
});

it('leaves a later snapshot when the earlier ones could not be read at first (#1166)', async () => {
  const { h, work, other } = await backed_up_work();
  const sub = h.drive.add_folder('Sub', work);
  h.drive.add_file('c.docx', sub);
  await h.run(WORK);
  h.drive.move(sub, other);
  h.unreadable_keys.push('onedrive/manifests/owner/od-snap-1-abc.json');
  const { summary } = await h.run(WORK);
  expect(summary.errors).toEqual([]);
  h.unreadable_keys.length = 0;

  await h.run(WORK);

  expect(h.live_paths()).toEqual(['/Work/in.docx']);
});

const UNMATCHED = expect.stringContaining('Folder scope "/Work" matches no folder');

describe('a scope that matches no folder (#1166)', () => {
  it.each([
    ['is renamed', 'rename'],
    ['is moved', 'move'],
  ] as const)('is reported by every run after the folder %s', async (_label, how) => {
    const { h, work, other } = await backed_up_work();
    if (how === 'rename') h.drive.rename(work, 'Work 2026');
    else h.drive.move(work, other);

    for (let run = 0; run < 2; run++) {
      const { summary } = await h.run(WORK);
      expect(summary).toMatchObject({ healthy: false, errors: [UNMATCHED], deleted_items: 0 });
      expect(summary.no_snapshot_reason).toBeUndefined();
    }
    // The files still exist, so a scope that no longer names their folder is not a deletion.
    expect(h.live_paths()).toEqual(['/Work/in.docx']);
  });

  it('keeps the files of a renamed folder through a full run too', async () => {
    const { h, work } = await backed_up_work();
    h.drive.rename(work, 'Work 2026');

    const { summary } = await h.run({ ...WORK, force_full: true });

    expect(summary).toMatchObject({ errors: [UNMATCHED], deleted_items: 0 });
    expect(h.live_paths()).toEqual(['/Work/in.docx']);
  });

  it('is reported when the folder was deleted, beside the deletions', async () => {
    const { h, work } = await backed_up_work();
    h.drive.remove(work);

    const { summary } = await h.run(WORK);

    expect(summary).toMatchObject({ healthy: false, errors: [UNMATCHED], deleted_items: 1 });
    expect(h.live_paths()).toEqual([]);
  });

  it('is reported by a first run with a mistyped folder', async () => {
    const h = folder_move_harness();
    h.drive.add_file('a.docx', h.drive.add_folder('Works'));

    expect((await h.run(WORK)).summary.errors).toEqual([UNMATCHED]);
  });

  it('is healthy again once the folder has its name back', async () => {
    const { h, work } = await backed_up_work();
    h.drive.rename(work, 'Work 2026');
    await h.run(WORK);
    h.drive.rename(work, 'Work');

    expect((await h.run(WORK)).summary).toMatchObject({ healthy: true, errors: [] });
    expect(h.live_paths()).toEqual(['/Work/in.docx']);
  });

  it('gives way to a new folder with the old name, without the files of the renamed one', async () => {
    const { h, work } = await backed_up_work();
    h.drive.rename(work, 'Work 2026');
    await h.run(WORK);
    h.drive.add_file('new.docx', h.drive.add_folder('Work'));

    expect((await h.run(WORK)).summary.healthy).toBe(true);
    expect(h.live_paths()).toEqual(['/Work/new.docx']);
  });

  it('is not reported when another drive of the owner has the folder', async () => {
    const drives = [stub_folder_tree_drive('d1'), stub_folder_tree_drive('d2')];
    const h = folder_move_harness(drives);
    drives[1]!.add_file('a.docx', drives[1]!.add_folder('Work'));

    expect((await h.run(WORK)).summary).toMatchObject({ healthy: true, errors: [] });
    expect(h.live_paths()).toEqual(['/Work/a.docx']);
  });
});
