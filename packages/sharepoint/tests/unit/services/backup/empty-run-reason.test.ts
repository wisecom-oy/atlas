/**
 * Issue #405: a site with nothing in it and a site already covered by a snapshot both returned
 * `snapshot: undefined`, `files_stored: 0`, `files_deduplicated: 0`, `healthy: true`, `errors: []`.
 * A consumer branching on that shape reported an empty site as backed up while no recovery point
 * existed for it, which is the one thing a backup product must not get wrong.
 */

import { describe, expect, it, vi } from 'vitest';
import type { SharePointDeltaCursor, SharePointSnapshotManifest } from '@wisecom/atlas-types';
import {
  make_connector,
  make_cursors,
  make_file_indexes,
  make_file_item,
  make_manifests,
  make_service,
} from './backup-determinism.fixtures';
import { latest_readable } from '@wisecom/atlas-types/testing/snapshot-manifests/readable-listing';

/** A cursor from an earlier run that knows the site holds one file. */
function cursor_knowing_a_file(): SharePointDeltaCursor {
  return {
    site_id: 'site-1',
    delta_link_by_drive: { 'drive-1': 'https://delta-link' },
    previous_path_by_file_id: { f1: '/Documents/Report.docx' },
    previous_name_by_file_id: { f1: 'Report.docx' },
    previous_etag_by_file_id: { f1: 'etag-1' },
    previous_kind_by_file_id: { f1: 'file' },
    updated_at: new Date().toISOString(),
    // Saved while the site had no snapshot, and none is stored, so the run resumes it (#725).
    snapshot_id: null,
  };
}

describe('SharePoint backup with no snapshot to create (issue #405)', () => {
  it('reports no_content when the site holds nothing and no snapshot exists', async () => {
    const result = await make_service({
      connector: make_connector({ list_document_libraries: vi.fn().mockResolvedValue([]) }),
    }).backup_site('tenant-1', 'site-1');

    expect(result.snapshot).toBeUndefined();
    expect(result.summary.snapshot_created).toBe(false);
    expect(result.summary.no_snapshot_reason).toBe('no_content');
  });

  it('reports no_changes when the cursor already knows a file', async () => {
    const result = await make_service({
      cursors: make_cursors(cursor_knowing_a_file()),
    }).backup_site('tenant-1', 'site-1');

    expect(result.snapshot).toBeUndefined();
    expect(result.summary.no_snapshot_reason).toBe('no_changes');
  });

  it('reports no_changes for an empty-looking run that has a snapshot in storage', async () => {
    // A cursor written before the kind map existed, or one whose files were all pruned from the
    // manifest by retention, still has a recovery point. Calling that no_content would raise a
    // false alarm about an unprotected site.
    const manifests = make_manifests();
    vi.mocked(manifests.find_latest_readable).mockResolvedValue(
      latest_readable({
        snapshot_id: 'sp-snap-1',
      } as SharePointSnapshotManifest),
    );

    const result = await make_service({
      manifests,
      connector: make_connector({ list_document_libraries: vi.fn().mockResolvedValue([]) }),
    }).backup_site('tenant-1', 'site-1');

    expect(result.summary.no_snapshot_reason).toBe('no_changes');
  });

  it('spends no second manifest lookup when the cursor already proves content', async () => {
    const manifests = make_manifests();

    await make_service({ manifests, cursors: make_cursors(cursor_knowing_a_file()) }).backup_site(
      'tenant-1',
      'site-1',
    );

    // The one lookup is the run's head check for damaged manifests (issue #709).
    expect(manifests.find_latest_readable).toHaveBeenCalledTimes(1);
  });

  it('leaves the reason unset when every processed item failed', async () => {
    // A failed item still counts as processed, so the run walked something and stored nothing.
    // Calling that `no_changes` would report a site as covered whose changes never landed.
    const connector = make_connector({
      fetch_delta: vi.fn().mockResolvedValue({
        drive_id: 'drive-1',
        delta_link: 'https://delta-link',
        items: [make_file_item('f1')],
        reset_detected: false,
      }),
      download_file_content: vi.fn().mockRejectedValue(new Error('download failed')),
    });

    const result = await make_service({ connector }).backup_site('tenant-1', 'site-1');

    expect(result.snapshot).toBeUndefined();
    expect(result.summary.healthy).toBe(false);
    expect(result.summary.no_snapshot_reason).toBeUndefined();
  });

  it('leaves the reason unset when a snapshot was created', async () => {
    const connector = make_connector({
      fetch_delta: vi.fn().mockResolvedValue({
        drive_id: 'drive-1',
        delta_link: 'https://delta-link',
        items: [make_file_item('f1')],
        reset_detected: false,
      }),
    });

    const result = await make_service({ connector, file_indexes: make_file_indexes() }).backup_site(
      'tenant-1',
      'site-1',
    );

    expect(result.summary.snapshot_created).toBe(true);
    expect(result.summary.no_snapshot_reason).toBeUndefined();
  });

  it('reports no_content when a full crawl of a library walks only folders', async () => {
    // The library root and its subfolders are delta items but not content, so they must not
    // make an empty library look like one that changed (issue #572).
    const connector = make_connector({
      fetch_delta: vi.fn().mockResolvedValue({
        drive_id: 'drive-1',
        delta_link: 'https://delta-link',
        items: [
          make_file_item('root', { kind: 'folder', file_name: 'Documents', parent_path: '/' }),
          make_file_item('sub', { kind: 'folder', file_name: 'Sub', parent_path: '/Documents' }),
        ],
        reset_detected: false,
      }),
    });

    const result = await make_service({ connector }).backup_site('tenant-1', 'site-1', {
      force_full: true,
    });

    expect(result.snapshot).toBeUndefined();
    expect(result.summary.no_snapshot_reason).toBe('no_content');
  });

  it('reports no_content when a full crawl of an empty library walks nothing', async () => {
    const result = await make_service().backup_site('tenant-1', 'site-1', { force_full: true });

    expect(result.summary.no_snapshot_reason).toBe('no_content');
  });

  it('reports no_content when the only change deletes a folder Graph sent without a facet', async () => {
    // A deletion carries no folder facet, so the mapper calls it a file. It is still not content.
    const cursor: SharePointDeltaCursor = {
      site_id: 'site-1',
      delta_link_by_drive: { 'drive-1': 'https://delta-link' },
      previous_path_by_file_id: { sub: '/Documents' },
      previous_name_by_file_id: { sub: 'Sub' },
      previous_etag_by_file_id: { sub: 'etag-sub' },
      previous_kind_by_file_id: { sub: 'folder' },
      updated_at: new Date().toISOString(),
      snapshot_id: null,
    };
    const connector = make_connector({
      fetch_delta: vi.fn().mockResolvedValue({
        drive_id: 'drive-1',
        delta_link: 'https://delta-link',
        items: [make_file_item('sub', { deleted: true })],
        reset_detected: false,
      }),
    });

    const result = await make_service({ connector, cursors: make_cursors(cursor) }).backup_site(
      'tenant-1',
      'site-1',
    );

    expect(result.summary.no_snapshot_reason).toBe('no_content');
  });

  it('reports no_changes when the run walked a file it left unchanged', async () => {
    // The cursor remembers the file's path, name and ETag but not its kind, so the file is walked,
    // skipped as unchanged, and proves content without a second manifest lookup (issue #572).
    const cursor: SharePointDeltaCursor = {
      site_id: 'site-1',
      delta_link_by_drive: { 'drive-1': 'https://delta-link' },
      previous_path_by_file_id: { f1: '/Docs' },
      previous_name_by_file_id: { f1: 'f1.docx' },
      previous_etag_by_file_id: { f1: 'etag-f1' },
      previous_kind_by_file_id: {},
      updated_at: new Date().toISOString(),
      snapshot_id: null,
    };
    const manifests = make_manifests();
    const connector = make_connector({
      fetch_delta: vi.fn().mockResolvedValue({
        drive_id: 'drive-1',
        delta_link: 'https://delta-link',
        items: [make_file_item('f1')],
        reset_detected: false,
      }),
    });

    const result = await make_service({
      connector,
      manifests,
      cursors: make_cursors(cursor),
    }).backup_site('tenant-1', 'site-1');

    expect(result.snapshot).toBeUndefined();
    expect(result.summary.no_snapshot_reason).toBe('no_changes');
    expect(manifests.find_latest_readable).toHaveBeenCalledTimes(1);
  });
});
