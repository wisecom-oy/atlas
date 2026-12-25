import { describe, expect, it } from 'vitest';
import type { SharePointDeltaCursor } from '@wisecom/atlas-types';
import { live_files, site_harness, tombstones_of } from './removed-library.fixtures';

/**
 * Issue #1164: only the libraries a run read were compared with the earlier snapshots, so the files
 * of a deleted library stayed live in every later snapshot, and no run said so.
 */

/** A site with two backed-up libraries: Documents with a.docx, Projects with p1.docx and p2.docx. */
async function backed_up_site() {
  const site = site_harness('Documents', 'Projects');
  site.library('Documents').drive.put_file('a.docx');
  for (const name of ['p1.docx', 'p2.docx']) site.library('Projects').drive.put_file(name);
  await site.run();
  return site;
}

type Site = Awaited<ReturnType<typeof backed_up_site>>;

function cursor_of(site: Site): SharePointDeltaCursor {
  return site.stores.saved_cursors.at(-1)!;
}

const READS = [
  { read: 'an incremental run', force_full: false },
  { read: 'a full run', force_full: true },
];

describe('files of a deleted SharePoint library (issue #1164)', () => {
  it.each(READS)('are recorded as deleted by $read', async ({ force_full }) => {
    const site = await backed_up_site();
    site.library('Projects').exists = false;

    const result = await site.run({ force_full });

    expect(tombstones_of(result)).toEqual(['p1.docx', 'p2.docx']);
    expect(result.summary).toMatchObject({ deleted_items: 2, healthy: true });
    expect(live_files(site)).toEqual(['a.docx']);
  });

  it('are recorded once, and later runs ask nothing more about the library', async () => {
    const site = await backed_up_site();
    site.library('Projects').exists = false;
    await site.run();
    site.probed.length = 0;

    const second = await site.run();

    expect(second.snapshot).toBeUndefined();
    expect(site.probed).toEqual([]);
    expect(Object.keys(cursor_of(site).delta_link_by_drive)).toEqual(['drive-Documents']);
    expect(Object.keys(cursor_of(site).previous_etag_by_file_id)).toEqual(['id-a.docx']);
    expect(tombstones_of(await site.run({ force_full: true }))).toEqual([]);
  });

  it('are recorded when the only library is gone and the listing is empty', async () => {
    const site = site_harness('Documents');
    site.library('Documents').drive.put_file('a.docx');
    await site.run();
    site.library('Documents').exists = false;

    expect(tombstones_of(await site.run())).toEqual(['a.docx']);
  });

  it('are recorded for the deleted one of two libraries with the same name', async () => {
    const site = await backed_up_site();
    const twin = site.add_library('drive-twin', 'Projects');
    twin.drive.put_file('t.docx');
    await site.run();
    twin.exists = false;

    expect(tombstones_of(await site.run())).toEqual(['t.docx']);
    expect(live_files(site)).toEqual(['a.docx', 'p1.docx', 'p2.docx']);
  });

  it('are recorded when the first read of the library never finished', async () => {
    const site = site_harness('Documents', 'Projects');
    site.library('Documents').drive.put_file('a.docx');
    for (const name of ['p1.docx', 'p2.docx']) site.library('Projects').drive.put_file(name);
    let processed = 0;
    await site.run({
      on_progress: ({ phase }) => void (phase === 'processing' && processed++),
      should_interrupt: () => processed > 2,
    });
    expect(live_files(site)).toContain('p1.docx');
    expect(cursor_of(site).delta_link_by_drive['drive-Projects']).toBeUndefined();
    site.library('Projects').exists = false;

    await site.run();

    expect(live_files(site)).toEqual(['a.docx']);
  });

  it('leave the failed files of that library with nothing to retry', async () => {
    const site = await backed_up_site();
    site.library('Projects').drive.put_file('p3.docx');
    site.faults.download_of = 'p3.docx';
    expect((await site.run()).summary.healthy).toBe(false);
    site.library('Projects').exists = false;

    const result = await site.run();

    expect(result.summary).toMatchObject({ healthy: true, warnings: [] });
    expect(cursor_of(site).failed_items).toEqual({});
  });

  it('are recorded again as live when the library returns with the same id', async () => {
    const site = await backed_up_site();
    site.library('Projects').exists = false;
    await site.run();
    site.library('Projects').exists = true;

    const result = await site.run();

    expect(result.snapshot?.entries.map((entry) => entry.change_type)).toEqual([
      'created',
      'created',
    ]);
    expect(live_files(site)).toEqual(['a.docx', 'p1.docx', 'p2.docx']);
  });

  it('are recorded as live again after a run that died before it saved its cursor', async () => {
    const site = await backed_up_site();
    site.library('Projects').exists = false;
    await site.run();
    site.stores.saved_cursors.pop();

    expect(tombstones_of(await site.run())).toEqual([]);
    site.library('Projects').exists = true;
    await site.run();

    expect(live_files(site)).toEqual(['a.docx', 'p1.docx', 'p2.docx']);
  });
});

describe('the folder index of a deleted SharePoint library (issue #1164)', () => {
  it('is dropped, and the other libraries keep theirs', async () => {
    const site = await backed_up_site();
    const documents = {
      'drive-Documents': { name: '', root_id: 'root' },
      plans: { name: 'Plans', parent_id: 'drive-Documents' },
    };
    const projects = {
      'drive-Projects': { name: '', root_id: 'root' },
      drafts: { name: 'Drafts', parent_id: 'drive-Projects' },
      old: { name: 'Old', parent_id: 'drafts' },
    };
    const folder_by_item_id = { ...documents, ...projects };
    site.stores.saved_cursors.push({ ...cursor_of(site), folder_by_item_id });
    site.library('Projects').exists = false;

    await site.run();

    expect(cursor_of(site).folder_by_item_id).toEqual(documents);
  });
});

describe('a SharePoint library that may still exist (issue #1164)', () => {
  it('records nothing when the listing fails', async () => {
    const site = await backed_up_site();
    const snapshots = site.stores.stored_manifests().length;
    site.library('Projects').exists = false;
    site.faults.listing = Object.assign(new Error('Service Unavailable'), { statusCode: 503 });

    await expect(site.run()).rejects.toThrow('Service Unavailable');

    expect(site.stores.stored_manifests()).toHaveLength(snapshots);
    expect(site.stores.saved_cursors).toHaveLength(1);
  });

  it.each(READS)('records nothing in $read when the listing left it out', async (read) => {
    const site = await backed_up_site();
    site.library('Projects').listed = false;

    const result = await site.run({ force_full: read.force_full });

    expect(tombstones_of(result)).toEqual([]);
    expect(live_files(site)).toEqual(['a.docx', 'p1.docx', 'p2.docx']);
    expect(cursor_of(site).delta_link_by_drive).toHaveProperty('drive-Projects');
  });

  it.each(READS)('is asked about again after $read could not tell', async ({ force_full }) => {
    const site = await backed_up_site();
    site.library('Projects').exists = false;
    site.faults.existence = Object.assign(new Error('Too many requests'), { statusCode: 429 });

    const undecided = await site.run({ force_full });

    expect(tombstones_of(undecided)).toEqual([]);
    expect(undecided.summary.healthy).toBe(false);
    expect(undecided.summary.errors).toEqual([
      expect.stringMatching(/drive-Projects.*Too many requests/),
    ]);
    delete site.faults.existence;
    expect(tombstones_of(await site.run())).toEqual(['p1.docx', 'p2.docx']);
  });

  it('records nothing when it was renamed', async () => {
    const site = await backed_up_site();
    site.library('Projects').name = 'Archive';

    expect(tombstones_of(await site.run({ force_full: true }))).toEqual([]);
    expect(site.probed).toEqual([]);
  });

  it('records nothing when the run was stopped', async () => {
    const site = await backed_up_site();
    site.library('Documents').drive.put_file('b.docx');
    site.library('Projects').exists = false;
    let processed = 0;

    const result = await site.run({
      on_progress: ({ phase }) => void (phase === 'processing' && processed++),
      should_interrupt: () => processed > 1,
    });

    expect(result.interrupted).toBe(true);
    expect(tombstones_of(result)).toEqual([]);
    expect(tombstones_of(await site.run())).toEqual(['p1.docx', 'p2.docx']);
  });
});
