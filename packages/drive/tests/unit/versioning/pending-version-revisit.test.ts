import { describe, expect, it, vi } from 'vitest';
import { GraphUnavailableError } from '@wisecom/atlas-types';
import { in_memory_tenant_context } from '@wisecom/atlas-types/testing/tenant-context/in-memory-tenant-context';
import { stub_drive_version_download } from '@wisecom/atlas-types/testing/drive/stub-drive-version-download';
import type { DriveContentConnector, DriveDeltaItem, DriveFileVersion } from '@/drive-ports';
import { build_drive_storage_keys } from '@/shared/storage-keys';
import type { RunVersionCollector } from '@/versioning/run-version-collector';
import {
  list_unattempted_pending_files,
  revisit_pending_versions,
  type PendingVersionRevisit,
} from '@/versioning/pending-version-revisit';

// Issue #1071: a pending file was revisited only when delta or the failed-item ledger presented it,
// and delta never presents an unchanged file again.

const KEYS = build_drive_storage_keys('test-drive');
const DRIVE = 'drive-1';
const ITEM = {
  item_id: 'item-1',
  drive_id: DRIVE,
  kind: 'file',
  file_name: 'Report.docx',
  parent_path: '/Documents',
  deleted: false,
} as DriveDeltaItem;

const VERSIONS: DriveFileVersion[] = [
  { version_id: '2.0', last_modified_at: '2026-02-01T00:00:00Z', size_bytes: 20 },
  { version_id: '1.0', last_modified_at: '2026-01-01T00:00:00Z', size_bytes: 10 },
];

function make_connector(): DriveContentConnector {
  return {
    list_file_versions: vi.fn().mockResolvedValue(VERSIONS),
    download_file_version: vi.fn().mockImplementation(stub_drive_version_download()),
    stream_file_version: vi.fn(),
  } as unknown as DriveContentConnector;
}

function make_versions(overrides: Partial<RunVersionCollector> = {}): RunVersionCollector {
  return { watermarks: {}, pending: {}, rows: new Map(), ...overrides };
}

function make_revisit(
  versions: RunVersionCollector,
  overrides: Partial<PendingVersionRevisit> = {},
): PendingVersionRevisit {
  const { ctx } = in_memory_tenant_context();
  return {
    scope: { keys: KEYS, connector: make_connector(), ctx, owner_id: 'owner-1', snapshot_id: 's' },
    drive_id: DRIVE,
    versions,
    fetch_item: vi.fn().mockResolvedValue(ITEM),
    ...overrides,
  };
}

function not_found_streak(reads: number, hours_ago: number) {
  return { reads, since: new Date(Date.now() - hours_ago * 60 * 60 * 1000).toISOString() };
}

describe('list_unattempted_pending_files', () => {
  it('lists this drive and records without a drive, skipping attempted files', () => {
    const versions = make_versions({
      pending: { a: { drive_id: DRIVE }, b: { drive_id: 'other' }, legacy: {}, done: {} },
      attempted: new Set(['done']),
    });

    expect(list_unattempted_pending_files(versions, DRIVE)).toEqual(['a', 'legacy']);
  });
});

describe('revisit_pending_versions', () => {
  it('reads nothing when no file is pending', async () => {
    const revisit = make_revisit(make_versions());

    const outcome = await revisit_pending_versions(revisit);

    expect(revisit.fetch_item).not.toHaveBeenCalled();
    expect(outcome).toMatchObject({ interrupted: false, totals: { versions_failed: 0 } });
  });

  it('captures the versions of an unpresented pending file and settles it', async () => {
    const versions = make_versions({ pending: { [ITEM.item_id]: { drive_id: DRIVE } } });

    const outcome = await revisit_pending_versions(make_revisit(versions));

    expect(outcome.totals).toMatchObject({ new_versions_stored: 2, versions_failed: 0 });
    expect(versions.pending).toEqual({});
    expect(versions.rows.get(ITEM.item_id)?.map((row) => row.version_id)).toEqual(['1.0', '2.0']);
  });

  it('finds a record without a drive and stamps the drive on a failed capture', async () => {
    const versions = make_versions({ pending: { [ITEM.item_id]: {} } });
    const revisit = make_revisit(versions);
    vi.mocked(revisit.scope.connector.download_file_version).mockRejectedValueOnce(
      Object.assign(new Error('Service Unavailable'), { statusCode: 503 }),
    );

    const outcome = await revisit_pending_versions(revisit);

    expect(outcome.totals.versions_failed).toBe(1);
    expect(versions.pending).toEqual({ [ITEM.item_id]: { drive_id: DRIVE } });
  });

  it('leaves a record without a drive alone when this drive does not hold it', async () => {
    const versions = make_versions({ pending: { [ITEM.item_id]: {} } });
    const revisit = make_revisit(versions, {
      fetch_item: vi.fn().mockRejectedValue(new Error('Invalid request')),
    });

    const outcome = await revisit_pending_versions(revisit);

    expect(outcome.totals.versions_failed).toBe(0);
    expect(versions.pending).toEqual({ [ITEM.item_id]: {} });
  });

  it('keeps a file that answers "not found" once, counting it failed', async () => {
    const versions = make_versions({ pending: { [ITEM.item_id]: { drive_id: DRIVE } } });
    const revisit = make_revisit(versions, { fetch_item: vi.fn().mockResolvedValue(undefined) });

    const outcome = await revisit_pending_versions(revisit);

    expect(outcome.totals.versions_failed).toBe(1);
    expect(versions.pending[ITEM.item_id]?.item_not_found?.reads).toBe(1);
  });

  it('drops a file whose "not found" answer is confirmed across 3 runs and 24 hours', async () => {
    const versions = make_versions({
      pending: { [ITEM.item_id]: { drive_id: DRIVE, item_not_found: not_found_streak(2, 25) } },
    });
    const revisit = make_revisit(versions, { fetch_item: vi.fn().mockResolvedValue(undefined) });

    const outcome = await revisit_pending_versions(revisit);

    expect(outcome.totals.versions_failed).toBe(0);
    expect(versions.pending).toEqual({});
  });

  it('counts a failed read and a failed version listing as failed versions', async () => {
    const versions = make_versions({
      pending: { a: { drive_id: DRIVE }, [ITEM.item_id]: { drive_id: DRIVE } },
    });
    const revisit = make_revisit(versions, {
      fetch_item: vi
        .fn()
        .mockImplementation(async (id: string) =>
          id === 'a' ? Promise.reject(new Error('Forbidden')) : ITEM,
        ),
    });
    vi.mocked(revisit.scope.connector.list_file_versions).mockRejectedValue(new Error('503'));

    const outcome = await revisit_pending_versions(revisit);

    expect(outcome.totals.versions_failed).toBe(2);
    expect(Object.keys(versions.pending).sort()).toEqual(['a', ITEM.item_id]);
  });

  it('lets a Graph outage through', async () => {
    const versions = make_versions({ pending: { [ITEM.item_id]: { drive_id: DRIVE } } });
    const outage = new GraphUnavailableError('Graph kept failing', { retries: 12, elapsed_ms: 1 });
    const revisit = make_revisit(versions, { fetch_item: vi.fn().mockRejectedValue(outage) });

    await expect(revisit_pending_versions(revisit)).rejects.toBe(outage);
    expect(versions.pending).toEqual({ [ITEM.item_id]: { drive_id: DRIVE } });
  });

  it('stops at an interrupt or a cancelled capture and keeps the file owed', async () => {
    const versions = make_versions({ pending: { [ITEM.item_id]: { drive_id: DRIVE } } });
    const stopped = await revisit_pending_versions(
      make_revisit(versions, { should_interrupt: () => true }),
    );
    expect(stopped.interrupted).toBe(true);

    const controller = new AbortController();
    const revisit = make_revisit(versions, {
      fetch_item: vi.fn().mockImplementation(async () => {
        controller.abort();
        throw new Error('aborted');
      }),
    });
    const cancelled = await revisit_pending_versions({
      ...revisit,
      scope: { ...revisit.scope, abort_signal: controller.signal },
    });

    expect(cancelled).toMatchObject({ interrupted: true, totals: { versions_failed: 0 } });
    expect(versions.pending).toEqual({ [ITEM.item_id]: { drive_id: DRIVE } });
  });

  it('leaves a file outside the run scope owed without listing its versions', async () => {
    const versions = make_versions({ pending: { [ITEM.item_id]: { drive_id: DRIVE } } });
    const revisit = make_revisit(versions, { in_scope: () => false });

    await revisit_pending_versions(revisit);

    expect(revisit.scope.connector.list_file_versions).not.toHaveBeenCalled();
    expect(versions.pending).toEqual({ [ITEM.item_id]: { drive_id: DRIVE } });
  });
});
