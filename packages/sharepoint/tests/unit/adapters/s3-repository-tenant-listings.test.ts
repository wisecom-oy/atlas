import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SharePointSnapshotManifest } from '@wisecom/atlas-types';
import { in_memory_tenant_context } from '@wisecom/atlas-types/testing/tenant-context/in-memory-tenant-context';
import { logger } from '@wisecom/atlas-core/utils/logger';
import { S3SharePointManifestRepository } from '@/adapters/s3-sharepoint-manifest-repository.adapter';
import { S3SharePointFileVersionIndexRepository } from '@/adapters/s3-sharepoint-file-version-index-repository.adapter';
import { sharepoint_run_index_key } from '@/services/shared/storage-keys';

/** Repository reads over the in-memory tenant: every site's summaries, and damaged indexes. */

const SITE_A = 'site-a';
const SITE_B = 'site-b';

function manifest(site_id: string, snapshot_id: string, day: number): SharePointSnapshotManifest {
  return {
    id: `${site_id}-${snapshot_id}`,
    tenant_id: 'tenant-1',
    site_id,
    snapshot_id,
    created_at: new Date(Date.UTC(2026, 0, day)),
    total_files: 0,
    total_size_bytes: 0,
    entries: [],
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('S3SharePointManifestRepository.list_all_snapshot_summaries', () => {
  it("lists every site's snapshots from their summary indexes", async () => {
    const harness = in_memory_tenant_context();
    const repo = new S3SharePointManifestRepository();
    await repo.save(harness.ctx, manifest(SITE_A, 'sp-snap-1', 1));
    await repo.save(harness.ctx, manifest(SITE_B, 'sp-snap-2', 2));

    const listing = await repo.list_all_snapshot_summaries(harness.ctx);

    expect(listing.unreadable_keys).toEqual([]);
    expect(
      listing.summaries.map((summary) => `${summary.site_id}/${summary.snapshot_id}`).sort(),
    ).toEqual([`${SITE_A}/sp-snap-1`, `${SITE_B}/sp-snap-2`]);
  });
});

describe('S3SharePointFileVersionIndexRepository.load_version_watermarks', () => {
  it('warns about a damaged index and still returns the watermarks of the readable ones', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const harness = in_memory_tenant_context();
    const repo = new S3SharePointFileVersionIndexRepository();
    await repo.write_run_index(harness.ctx, SITE_A, 'sp-snap-1', [
      {
        file_id: 'file-1',
        site_id: SITE_A,
        versions: [
          {
            snapshot_id: 'sp-snap-1',
            backup_at: '2026-01-01T00:00:00.000Z',
            drive_id: 'drive-1',
            file_name: 'Report.docx',
            parent_path: '/',
            version_id: '1.0',
            last_modified_at: '2025-12-31T10:00:00Z',
            size_bytes: 10,
            change_type: 'updated',
          },
        ],
      },
    ]);
    const damaged_key = sharepoint_run_index_key(SITE_A, 'sp-snap-2');
    harness.set_raw(damaged_key, Buffer.from('garbage'));

    const watermarks = await repo.load_version_watermarks(harness.ctx, SITE_A);

    expect(watermarks).toEqual({
      'file-1': { last_modified_at: '2025-12-31T10:00:00Z', version_ids: ['1.0'] },
    });
    expect(warn).toHaveBeenCalledWith(
      `Version index ${damaged_key} could not be read; its versions will be captured again`,
    );
  });
});
