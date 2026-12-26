import 'reflect-metadata';

import { describe, expect, it, vi } from 'vitest';
import type { SharePointFileVersion } from '@wisecom/atlas-types';

import { VERSIONS, harness } from './version-capture.fixtures';

/**
 * Issue #1158: a killed process saves no cursor, so it leaves no pending record either. The rerun
 * found the content deduplicated and skipped the versions for good. The cursor now records which
 * state of each file its versions were read at.
 */
const FILES = ['A.docx', 'B.docx', 'C.docx'];
const FILE_IDS = FILES.map((file_name) => `id-${file_name}`);
const NEWER_VERSION: SharePointFileVersion = {
  version_id: '3.0',
  last_modified_at: '2026-03-01T00:00:00Z',
  size_bytes: 30,
};

type Harness = ReturnType<typeof harness>;

/** A call that never answers: the run stops there and saves nothing more, as a kill leaves it. */
const never = (): Promise<never> => new Promise(() => undefined);

/** Starts a run, waits until it hangs in `hanging`, and abandons it. */
async function kill_run_at(h: Harness, hanging: { mock: { calls: unknown[] } }, call: number) {
  void h.run();
  await vi.waitFor(() => expect(hanging.mock.calls).toHaveLength(call));
}

/** Version downloads since the last reset, as `file:version`, sorted. */
const downloads = (h: Harness): string[] =>
  h.connector.download_file_version.mock.calls
    .map(([, item_id, version_id]) => `${item_id}:${version_id}`)
    .sort();

const every = (...version_ids: string[]): string[] =>
  FILE_IDS.flatMap((file_id) => version_ids.map((version_id) => `${file_id}:${version_id}`));

/** The cursor a release before #1158 saved after a kill: content tracked, versions never read. */
function save_cursor_without_version_reads(h: Harness): void {
  const cursor = { ...h.cursor()!, version_watermark_by_file_id: {} };
  delete (cursor as { versions_read_etag_by_file_id?: unknown }).versions_read_etag_by_file_id;
  h.stores.saved_cursors.push(cursor);
}

describe('SharePoint version capture after a killed process (issue #1158)', () => {
  it.each([1, 2, 3])(
    'captures every file on the rerun of a first backup killed at file %i',
    async (n) => {
      const h = harness();
      FILES.forEach((file_name) => h.drive.put_file(file_name));
      for (let file = 1; file < n; file++)
        h.connector.list_file_versions.mockResolvedValueOnce(VERSIONS);
      h.connector.list_file_versions.mockImplementationOnce(never);
      await kill_run_at(h, h.connector.list_file_versions, n);
      h.connector.download_file_version.mockClear();

      const rerun = await h.run();

      expect(rerun.summary.files_deduplicated).toBe(n);
      expect(downloads(h)).toEqual(every('1.0', '2.0'));
      expect(rerun.summary.healthy).toBe(true);
    },
  );

  it.each([1, 2, 3])(
    'captures the newer versions after an incremental run killed at file %i',
    async (n) => {
      const h = harness();
      FILES.forEach((file_name) => h.drive.put_file(file_name));
      await h.run();
      FILES.forEach((file_name) => h.drive.put_file(file_name));
      h.connector.list_file_versions.mockClear();
      h.connector.list_file_versions.mockResolvedValue([NEWER_VERSION, ...VERSIONS]);
      for (let file = 1; file < n; file++) {
        h.connector.list_file_versions.mockResolvedValueOnce([NEWER_VERSION, ...VERSIONS]);
      }
      h.connector.list_file_versions.mockImplementationOnce(never);
      await kill_run_at(h, h.connector.list_file_versions, n);
      h.connector.download_file_version.mockClear();

      await h.run();

      expect(downloads(h)).toEqual(every('3.0'));
    },
  );

  it('captures every file again when the process is killed before the cursor is saved', async () => {
    const h = harness();
    FILES.forEach((file_name) => h.drive.put_file(file_name));
    h.save_cursor.mockImplementationOnce(never);
    await kill_run_at(h, h.save_cursor, 1);
    h.connector.download_file_version.mockClear();

    await h.run();

    expect(downloads(h)).toEqual(every('1.0', '2.0'));
  });

  it('repairs files an earlier release left without versions on the next full run, once', async () => {
    const h = harness();
    FILES.forEach((file_name) => h.drive.put_file(file_name));
    await h.run();
    save_cursor_without_version_reads(h);
    h.connector.download_file_version.mockClear();
    h.connector.list_file_versions.mockClear();

    await h.run(true);
    expect(downloads(h)).toEqual(every('1.0', '2.0'));
    await h.run(true);

    expect(h.connector.list_file_versions).toHaveBeenCalledTimes(FILES.length);
  });

  it('asks once about a file that has no earlier versions', async () => {
    const h = harness();
    h.connector.list_file_versions.mockResolvedValue([]);
    FILES.forEach((file_name) => h.drive.put_file(file_name));

    await h.run();
    await h.run(true);
    await h.run(true);

    expect(h.connector.list_file_versions).toHaveBeenCalledTimes(FILES.length);
  });

  it('asks about no file delta does not present on the first incremental run after an upgrade', async () => {
    const h = harness();
    FILES.forEach((file_name) => h.drive.put_file(file_name));
    await h.run();
    save_cursor_without_version_reads(h);
    h.connector.list_file_versions.mockClear();
    h.drive.put_file('B.docx');

    await h.run();

    expect(h.connector.list_file_versions.mock.calls).toEqual([[h.drive.drive_id, 'id-B.docx']]);
  });
});
