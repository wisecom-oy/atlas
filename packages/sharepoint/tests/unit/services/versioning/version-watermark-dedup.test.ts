import { describe, it, expect, vi, type Mock } from 'vitest';
import type { SharePointDeltaCursor } from '@wisecom/atlas-types';
import { stub_drive_version_download } from '@wisecom/atlas-types/testing/drive/stub-drive-version-download';
import {
  make_connector,
  make_cursors,
  make_file_indexes,
  make_file_item,
  make_service,
} from '../backup/backup-determinism.fixtures';

// Issue #161: version dedup used to preload the whole version index on every
// run, which is one GET per backup ever taken for the site. It now rides on
// the delta cursor, so a steady-state run reads no index objects at all.

const VERSIONS = [
  { version_id: '2.0', last_modified_at: '2026-02-01T00:00:00Z', size_bytes: 20 },
  { version_id: '1.0', last_modified_at: '2026-01-01T00:00:00Z', size_bytes: 10 },
];

const COMPLETE_WATERMARK = {
  last_modified_at: '2026-02-01T00:00:00Z',
  version_ids: ['2.0'],
};

function make_cursor(
  watermarks: SharePointDeltaCursor['version_watermark_by_file_id'],
): SharePointDeltaCursor {
  return {
    site_id: 'site-1',
    delta_link_by_drive: { 'drive-1': 'https://delta-link-0' },
    previous_path_by_file_id: {},
    previous_name_by_file_id: {},
    previous_etag_by_file_id: {},
    previous_kind_by_file_id: {},
    ...(watermarks !== undefined ? { version_watermark_by_file_id: watermarks } : {}),
    updated_at: '2026-01-01T00:00:00Z',
    // Saved while the site had no snapshot, and none is stored, so the run resumes it (#725).
    snapshot_id: null,
  };
}

function make_failed_record(item_id: string) {
  return {
    item_id,
    drive_id: 'drive-1',
    name: `${item_id}.docx`,
    reason: 'file content could not be downloaded',
    attempts: 1,
    first_failed_at: '2026-01-01T00:00:00.000Z',
    last_failed_at: '2026-01-02T00:00:00.000Z',
  };
}

/**
 * `failing_library_scan` retries one ledger item, which captures its version history, and then
 * fails the library's delta pass, which costs the library its accumulated entries. The run
 * finalizes with no snapshot while still holding the version rows captured before the failure.
 *
 * The failure used to be injected through a throwing `fetch_item_by_id` during the retry. That
 * is no longer a library-level failure: it is caught and recorded per item (issue #371). The
 * delta pass is the remaining way a library loses its entries, and the invariant under test,
 * rows before watermark, is the same either way.
 */
function make_harness(
  stored_cursor: SharePointDeltaCursor | undefined,
  options: { failing_library_scan?: boolean } = {},
) {
  const connector = make_connector({
    fetch_delta: options.failing_library_scan
      ? vi.fn().mockRejectedValue(new Error('library scan failed'))
      : vi.fn().mockResolvedValue({
          drive_id: 'drive-1',
          delta_link: 'https://delta-link',
          items: [make_file_item('f1')],
          reset_detected: false,
        }),
    fetch_item_by_id: vi.fn((_t: string, _s: string, _d: string, item_id: string) =>
      Promise.resolve(make_file_item(item_id)),
    ),
    list_file_versions: vi.fn().mockResolvedValue(VERSIONS),
    download_file_version: vi.fn().mockImplementation(stub_drive_version_download('old-content')),
  } as never);
  const file_indexes = make_file_indexes();
  const cursors = make_cursors(
    options.failing_library_scan
      ? {
          ...(stored_cursor as SharePointDeltaCursor),
          failed_items: { f1: make_failed_record('f1') },
        }
      : stored_cursor,
  );
  return {
    service: make_service({ connector, file_indexes, cursors }),
    connector,
    file_indexes,
    cursors,
  };
}

/** The cursor the run persisted, whichever finalize path saved it. */
function saved_cursor(cursors: { save: unknown }): SharePointDeltaCursor {
  const save = cursors.save as unknown as Mock;
  return save.mock.calls.at(-1)?.[1] as SharePointDeltaCursor;
}

describe('SharePoint version dedup watermarks (issue #161)', () => {
  it('reads no index objects when the cursor already carries watermarks', async () => {
    const { service, file_indexes, connector } = make_harness(
      make_cursor({ f1: COMPLETE_WATERMARK }),
    );

    await service.backup_site('tenant-1', 'site-1', {});

    expect(file_indexes.load_version_watermarks).not.toHaveBeenCalled();
    expect(connector.download_file_version).not.toHaveBeenCalled();
  });

  it('seeds watermarks from the index once when upgrading a cursor without them', async () => {
    const { service, file_indexes } = make_harness(make_cursor(undefined));

    await service.backup_site('tenant-1', 'site-1', {});

    expect(file_indexes.load_version_watermarks).toHaveBeenCalledTimes(1);
  });

  it('persists the advanced watermark so the next run skips those versions', async () => {
    const { service, cursors } = make_harness(make_cursor({}));

    await service.backup_site('tenant-1', 'site-1', {});

    expect(saved_cursor(cursors).version_watermark_by_file_id).toEqual({
      f1: COMPLETE_WATERMARK,
    });
  });

  it('keeps watermarks across a forced full run, which only resets the delta link', async () => {
    const { service, file_indexes, connector } = make_harness(
      make_cursor({ f1: COMPLETE_WATERMARK }),
    );

    await service.backup_site('tenant-1', 'site-1', { force_full: true });

    // A forced full re-reads every file from Graph, but re-downloading version
    // history Atlas already holds is pure waste.
    expect(file_indexes.load_version_watermarks).not.toHaveBeenCalled();
    expect(connector.download_file_version).not.toHaveBeenCalled();
  });

  it('writes the run index before the cursor when a library keeps no entries', async () => {
    const { service, file_indexes, cursors } = make_harness(make_cursor({}), {
      failing_library_scan: true,
    });

    const result = await service.backup_site('tenant-1', 'site-1', {});

    expect(result.summary.snapshot_created).toBe(false);
    // The cursor tells the next run what to skip, so it must never be durable ahead of the rows
    // that describe what this run captured.
    const write_run_index = file_indexes.write_run_index as unknown as Mock;
    const save = cursors.save as unknown as Mock;
    expect(write_run_index.mock.invocationCallOrder[0]).toBeLessThan(
      save.mock.invocationCallOrder.at(-1) as number,
    );
  });
});
