import { describe, it, expect, vi } from 'vitest';
import type { HeldOwnerLease } from '@wisecom/atlas-types';
import { stub_tenant_context } from '@wisecom/atlas-types/testing/tenant-context/stub-tenant-context';
import {
  persist_drive_snapshot_backup,
  type DriveSnapshotStores,
} from '@/backup/snapshot-build/snapshot-persistence';
import { ONEDRIVE_OWNER, earlier_version_row, plain_entry } from './provider-output.fixtures';

interface Manifest {
  readonly snapshot_id: string;
}
interface Cursor {
  readonly owner_id: string;
}

/** Stores that log each write, under a lease that is lost once `lose_after` checks have passed. */
function recording_stores(lose_after = Infinity): {
  stores: DriveSnapshotStores<Manifest, { owner_id: string }, Cursor>;
  log: string[];
} {
  const log: string[] = [];
  let checks = 0;
  const lease: HeldOwnerLease = {
    storage_key: 'lease.json',
    assert_held: () => {
      checks += 1;
      log.push('assert_held');
      if (checks > lose_after) throw new Error('lease lost');
    },
    release: async () => undefined,
  };
  return {
    log,
    stores: {
      manifests: { save: vi.fn(async () => void log.push('manifest')) },
      file_indexes: {
        write_run_index: vi.fn(async (_ctx, owner_id, snapshot_id, indexes) => {
          log.push(`index ${owner_id}/${snapshot_id} rows=${indexes.length}`);
        }),
      },
      cursors: { save: vi.fn(async () => void log.push('cursor')) },
      lease,
    },
  };
}

const COMMIT = {
  snapshot: { snapshot_id: 'snap-1' },
  entries: [plain_entry('f1')],
  cursor: { owner_id: 'owner-1' },
  collected_rows: new Map([['f2', [earlier_version_row('/')]]]),
};

describe('persist_drive_snapshot_backup', () => {
  it('writes manifest, version index and cursor in that order, each behind a lease check', async () => {
    const { stores, log } = recording_stores();
    const run = { ctx: stub_tenant_context().ctx, owner: ONEDRIVE_OWNER };

    await persist_drive_snapshot_backup(run, stores, COMMIT);

    expect(log).toEqual([
      'assert_held',
      'manifest',
      'index owner-1/snap-1 rows=2',
      'assert_held',
      'cursor',
    ]);
  });

  it('commits nothing when the lease is already lost (issue #623)', async () => {
    const { stores, log } = recording_stores(0);
    const run = { ctx: stub_tenant_context().ctx, owner: ONEDRIVE_OWNER };

    await expect(persist_drive_snapshot_backup(run, stores, COMMIT)).rejects.toThrow('lease lost');
    expect(log).toEqual(['assert_held']);
  });

  it('saves no cursor when the lease is lost after the manifest', async () => {
    const { stores, log } = recording_stores(1);
    const run = { ctx: stub_tenant_context().ctx, owner: ONEDRIVE_OWNER };

    await expect(persist_drive_snapshot_backup(run, stores, COMMIT)).rejects.toThrow('lease lost');
    expect(log).not.toContain('cursor');
  });

  it('writes the index rows under the provider owner field', async () => {
    const { stores } = recording_stores();
    const run = { ctx: stub_tenant_context().ctx, owner: ONEDRIVE_OWNER };

    await persist_drive_snapshot_backup(run, stores, COMMIT);

    const rows = vi.mocked(stores.file_indexes.write_run_index).mock.calls[0]?.[3];
    expect(rows?.map((row) => [row.file_id, row.owner_id])).toEqual([
      ['f1', 'owner-1'],
      ['f2', 'owner-1'],
    ]);
  });
});
