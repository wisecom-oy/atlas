import 'reflect-metadata';

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SharePointBackupResult } from '@wisecom/atlas-types';
import { stub_drive_version_download } from '@wisecom/atlas-types/testing/drive/stub-drive-version-download';

import {
  FILE_ID,
  T0,
  HOUR_MS,
  COMPLETE_WATERMARK,
  not_found,
  harness,
} from './version-capture.fixtures';

/**
 * Issue #858: a library item that failed after a file's content was stored left the rerun finding that
 * content deduplicated, and version capture was skipped for good. Issue #855: one 404 on a listed
 * version's content was counted as expired and the watermark moved past it.
 */
afterEach(() => {
  vi.useRealTimers();
});

describe('SharePoint version capture after a failed run (issue #858)', () => {
  it('captures the versions on the rerun although the content deduplicates', async () => {
    const h = harness();
    h.drive.put_file('Report.docx');
    h.connector.list_file_versions.mockRejectedValueOnce(new Error('503 Service Unavailable'));

    const failed = await h.run();
    expect(failed.summary.healthy).toBe(false);
    expect(h.cursor()?.pending_versions_by_file_id).toEqual({
      [FILE_ID]: { drive_id: h.drive.drive_id },
    });

    const rerun = await h.run();

    expect(rerun.summary.files_deduplicated).toBe(1);
    expect(h.downloaded().sort()).toEqual(['1.0', '2.0']);
    expect(h.cursor()?.version_watermark_by_file_id?.[FILE_ID]).toEqual(COMPLETE_WATERMARK);
    expect(h.cursor()?.pending_versions_by_file_id).toEqual({});
    expect(rerun.summary.healthy).toBe(true);
  });

  it('asks Graph nothing about the versions of a deduplicated file already captured', async () => {
    const h = harness();
    h.drive.put_file('Report.docx');
    await h.run();
    const listings = h.connector.list_file_versions.mock.calls.length;

    // A full read presents every file again, and every one deduplicates.
    const full = await h.run(true);

    expect(full.summary.files_deduplicated).toBe(1);
    expect(h.connector.list_file_versions).toHaveBeenCalledTimes(listings);
    expect(h.downloaded()).toHaveLength(2);
  });
});

describe('SharePoint "not found" on a listed version (issue #855)', () => {
  it('holds the watermark on a one-off 404 and captures the version on a later run', async () => {
    const h = harness();
    h.drive.put_file('Report.docx');
    h.connector.download_file_version.mockRejectedValueOnce(not_found());

    const first = await h.run();
    expect(first.summary.versions_unavailable).toBe(0);
    expect(first.summary.healthy).toBe(false);
    expect(h.cursor()?.version_watermark_by_file_id?.[FILE_ID]).toBeUndefined();

    h.drive.put_file('Report.docx');
    await h.run();

    // 2.0 comes again too: the held watermark covers neither, and storage deduplicates it.
    expect(h.downloaded()).toEqual(['1.0', '2.0', '1.0', '2.0']);
    expect(h.cursor()?.version_watermark_by_file_id?.[FILE_ID]).toEqual(COMPLETE_WATERMARK);
    expect(h.cursor()?.pending_versions_by_file_id).toEqual({});
  });

  it('accepts a version that keeps answering 404 after 3 runs spanning 24 hours', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const h = harness();
    h.connector.download_file_version.mockImplementation(async (_d, _i, version_id, size) => {
      if (version_id === '1.0') throw not_found();
      return await stub_drive_version_download()(_d, _i, version_id, size);
    });

    const results: SharePointBackupResult[] = [];
    for (const hours of [0, 12, 25]) {
      vi.setSystemTime(new Date(T0.getTime() + hours * HOUR_MS));
      h.drive.put_file('Report.docx');
      results.push(await h.run());
    }

    expect(results.map((result) => result.summary.healthy)).toEqual([false, false, true]);
    expect(results[2]?.summary.versions_unavailable).toBe(1);
    expect(h.cursor()?.version_watermark_by_file_id?.[FILE_ID]).toEqual(COMPLETE_WATERMARK);
    expect(h.cursor()?.pending_versions_by_file_id).toEqual({});
  });
});
