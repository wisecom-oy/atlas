import 'reflect-metadata';

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SharePointBackupResult } from '@wisecom/atlas-types';
import { stub_drive_version_download } from '@wisecom/atlas-types/testing/drive/stub-drive-version-download';

import {
  COMPLETE_WATERMARK,
  FILE_ID,
  HOUR_MS,
  T0,
  harness,
  not_found,
} from './version-capture.fixtures';

/**
 * Issue #1071: a historical version that failed to download kept its file pending, but the pending
 * record was read only when delta or the failed-item ledger presented the file. Delta never
 * presents an unchanged file again, so the next run asked Graph nothing and reported healthy.
 */
function unavailable(): Error {
  return Object.assign(new Error('Service Unavailable'), { statusCode: 503 });
}

/** Fails every content read of version 1.0 with `fail`, and serves every other version. */
function fail_version_one(h: ReturnType<typeof harness>, fail: () => Error): void {
  h.connector.download_file_version.mockImplementation(async (_d, _i, version_id, size) => {
    if (version_id === '1.0') throw fail();
    return await stub_drive_version_download()(_d, _i, version_id, size);
  });
}

afterEach(() => {
  vi.useRealTimers();
});

describe('SharePoint pending versions of an unchanged file (issue #1071)', () => {
  it('captures the failed version on the next run although the file did not change', async () => {
    const h = harness();
    h.drive.put_file('Report.docx');
    h.connector.download_file_version.mockRejectedValueOnce(unavailable());

    const failed = await h.run();
    expect(failed.summary.healthy).toBe(false);
    expect(h.cursor()?.pending_versions_by_file_id).toEqual({
      [FILE_ID]: { drive_id: h.drive.drive_id },
    });

    const rerun = await h.run();

    expect(rerun.summary.files_stored + rerun.summary.files_deduplicated).toBe(0);
    expect(h.connector.fetch_item_by_id).toHaveBeenCalledWith(
      expect.objectContaining({ drive_id: h.drive.drive_id }),
      FILE_ID,
    );
    // 2.0 comes again too: the held watermark covers neither, and storage deduplicates it.
    expect(h.downloaded()).toEqual(['1.0', '2.0', '1.0', '2.0']);
    expect(h.cursor()?.version_watermark_by_file_id?.[FILE_ID]).toEqual(COMPLETE_WATERMARK);
    expect(h.cursor()?.pending_versions_by_file_id).toEqual({});
    expect(rerun.summary.healthy).toBe(true);
  });

  it('keeps every run partial while the version keeps failing', async () => {
    const h = harness();
    h.drive.put_file('Report.docx');
    fail_version_one(h, unavailable);

    const results = [await h.run(), await h.run(), await h.run()];

    expect(results.map((result) => result.summary.healthy)).toEqual([false, false, false]);
    expect(results.every((result) => result.summary.errors.length > 0)).toBe(true);
    expect(h.cursor()?.pending_versions_by_file_id?.[FILE_ID]).toBeDefined();
  });

  it('accepts a version of an unchanged file that keeps answering 404 after 3 runs spanning 24 hours', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const h = harness();
    h.drive.put_file('Report.docx');
    fail_version_one(h, not_found);

    const results: SharePointBackupResult[] = [];
    for (const hours of [0, 12, 25]) {
      vi.setSystemTime(new Date(T0.getTime() + hours * HOUR_MS));
      results.push(await h.run());
    }

    expect(results.map((result) => result.summary.healthy)).toEqual([false, false, true]);
    expect(results[2]?.summary.versions_unavailable).toBe(1);
    expect(h.cursor()?.version_watermark_by_file_id?.[FILE_ID]).toEqual(COMPLETE_WATERMARK);
    expect(h.cursor()?.pending_versions_by_file_id).toEqual({});
  });

  it('drops the pending record of a file deleted before the next run', async () => {
    const h = harness();
    h.drive.put_file('Report.docx');
    h.connector.download_file_version.mockRejectedValueOnce(unavailable());
    await h.run();

    h.drive.remove_file('Report.docx');
    const rerun = await h.run();

    expect(h.cursor()?.pending_versions_by_file_id).toEqual({});
    expect(h.connector.fetch_item_by_id).not.toHaveBeenCalled();
    expect(rerun.summary.healthy).toBe(true);
  });

  it('reads no file by id and lists no versions when nothing is pending', async () => {
    const h = harness();
    h.drive.put_file('Report.docx');
    await h.run();
    const listings = h.connector.list_file_versions.mock.calls.length;

    const rerun = await h.run();

    expect(rerun.summary.healthy).toBe(true);
    expect(h.connector.fetch_item_by_id).not.toHaveBeenCalled();
    expect(h.connector.list_file_versions).toHaveBeenCalledTimes(listings);
  });
});
