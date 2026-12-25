import { describe, expect, it } from 'vitest';
import type { Manifest, OutlookSnapshotSummary, TenantContext } from '@wisecom/atlas-types';
import { OwnerLeaseLostError } from '@wisecom/atlas-types';
import { in_memory_tenant_context } from '@wisecom/atlas-types/testing/tenant-context/in-memory-tenant-context';
import { stub_owner_leases } from '@wisecom/atlas-types/testing/stub-owner-leases';
import {
  outlook_id_set_key,
  read_outlook_id_sets,
  write_outlook_id_sets,
} from '@/services/catalog/snapshot-id-sets';
import { count_objects_by_snapshot } from '@/services/catalog/snapshot-object-count';
import {
  load_snapshot_summaries,
  write_snapshot_summaries,
} from '@wisecom/atlas-core/services/shared/snapshot-summary/snapshot-summary-store';
import { S3OutlookManifestRepository } from '@/adapters/s3-outlook-manifest-repository.adapter';
import {
  OUTLOOK_SUMMARY_LAYOUT,
  outlook_summary_key,
  summarize_outlook_manifest,
} from '@/adapters/outlook-snapshot-summary-layout';
import { outlook_manifest_key } from '@/adapters/outlook-manifest-reader';

const OWNER = 'user@test.com';

function run(
  snapshot_id: string,
  day: number,
  ids: readonly string[],
  removed?: string[],
): Manifest {
  return {
    id: `id-${snapshot_id}`,
    tenant_id: 'test-tenant',
    owner_id: OWNER,
    snapshot_id,
    created_at: new Date(Date.UTC(2026, 0, day)),
    total_objects: ids.length,
    total_size_bytes: ids.length,
    delta_links: {},
    entries: ids.map((object_id) => ({
      object_id,
      storage_key: `data/${OWNER}/${object_id}`,
      checksum: object_id,
      size_bytes: 1,
    })),
    ...(removed ? { removed_object_ids: removed } : {}),
  };
}

const messages = (prefix: string, count: number) =>
  Array.from({ length: count }, (_, i) => `${prefix}-${i}`);

/** Chain: a baseline of a, b, c; then d and e arrive and a is read again; then b is removed. */
const CHAIN = [
  run('s1', 1, ['a', 'b', 'c']),
  run('s2', 2, ['d', 'e', 'a']),
  run('s3', 3, [], ['b']),
];
const EXPECTED_COUNTS = { s1: 3, s2: 5, s3: 4 };

async function saved(manifests: readonly Manifest[]) {
  const mem = in_memory_tenant_context();
  const repo = new S3OutlookManifestRepository();
  for (const manifest of manifests) await repo.save(mem.ctx, manifest);
  return { mem, repo };
}

function stored_summary(mem: ReturnType<typeof in_memory_tenant_context>): string {
  const key = outlook_summary_key(OWNER);
  return mem.ctx.decrypt(mem.raw(key)!, key).toString('utf-8');
}

/** One message, moved from the inbox to the archive while a run failed, as 7.6 recorded it. */
const MOVED_CHAIN = [
  moved_message_run('s1', 1, { inbox: 'i1', archive: 'a1' }, 'inbox'),
  moved_message_run('s2', 2, { inbox: 'i1', archive: 'a2' }, 'archive'),
  { ...moved_message_run('s3', 3, { inbox: 'i2', archive: 'a2' }), removed_object_ids: ['m'] },
];

function moved_message_run(
  snapshot_id: string,
  day: number,
  delta_links: Record<string, string>,
  folder_id?: string,
): Manifest {
  const manifest = run(snapshot_id, day, folder_id ? ['m'] : []);
  return {
    ...manifest,
    delta_links,
    folders: ['inbox', 'archive'].map((id) => ({
      folder_id: id,
      display_name: id,
      folder_path: id,
      total_item_count: 1,
    })),
    entries: manifest.entries.map((entry) => ({ ...entry, ...(folder_id && { folder_id }) })),
  };
}

/** Rewrites the summary's counts and the ID-set objects as a release before #1156 left them. */
async function store_as_before_1156(
  mem: ReturnType<typeof in_memory_tenant_context>,
  counts: Record<string, number>,
): Promise<void> {
  const stored = await load_snapshot_summaries(mem.ctx, OUTLOOK_SUMMARY_LAYOUT, OWNER);
  const rows = stored!.summaries.map((row) => ({
    ...row,
    chain_object_count: counts[row.snapshot_id],
  }));
  await write_snapshot_summaries(mem.ctx, OUTLOOK_SUMMARY_LAYOUT, OWNER, rows, stored?.etag);
  for (const { snapshot_id } of rows) {
    const { placement: _placement, ...sets } = (await read_outlook_id_sets(
      fresh_context(mem),
      OWNER,
      snapshot_id,
    ))!;
    await write_outlook_id_sets(fresh_context(mem), OWNER, snapshot_id, sets);
  }
}

/** A second context over the same bucket that also lists the key of every object it reads. */
function recording_context(mem: ReturnType<typeof in_memory_tenant_context>) {
  const reads: string[] = [];
  const get = async (key: string): Promise<Buffer> => {
    reads.push(key);
    return mem.ctx.storage.get(key);
  };
  const ctx: TenantContext = { ...mem.ctx, storage: { ...mem.ctx.storage, get } };
  return { ctx, reads };
}

/** A second context over the same bucket, as a later run opens: it starts with no cached ID sets. */
function fresh_context(mem: ReturnType<typeof in_memory_tenant_context>): TenantContext {
  return { ...mem.ctx };
}

function counts_of(rows: readonly OutlookSnapshotSummary[]): Record<string, number> {
  return Object.fromEntries(count_objects_by_snapshot(rows));
}

describe('Outlook summary index without message IDs (#921)', () => {
  it('keeps each chain count in the summary and the hashed IDs in one object per snapshot', async () => {
    const { mem, repo } = await saved(CHAIN);

    const listing = await repo.list_snapshot_summaries(mem.ctx, OWNER);

    expect(counts_of(listing.summaries)).toEqual(EXPECTED_COUNTS);
    expect(stored_summary(mem)).not.toContain('object_ids');
    for (const { snapshot_id } of CHAIN) {
      expect(mem.raw(outlook_id_set_key(OWNER, snapshot_id))).toBeDefined();
    }
  });

  it('writes a summary whose size does not depend on the number of messages', async () => {
    const small = await saved([run('s1', 1, messages('m', 10))]);
    const large = await saved([run('s1', 1, messages('m', 10_000))]);

    const size = (s: typeof small) => stored_summary(s.mem).length;

    // Inline, 10,000 hashed IDs alone would add 160,000 characters; only the counts' digits differ.
    expect(size(large) - size(small)).toBeLessThan(64);
  });

  it('reads a listing from the summary alone once every row carries its count', async () => {
    const { mem, repo } = await saved(CHAIN);
    const later = fresh_context(mem);
    const reads: string[] = [];
    const get = later.storage.get.bind(later.storage);
    later.storage.get = async (key: string) => {
      reads.push(key);
      return get(key);
    };

    await repo.list_snapshot_summaries(later, OWNER);

    expect(reads.filter((key) => key.includes('/id-sets/'))).toEqual([]);
    expect(reads.filter((key) => key.startsWith('manifests/'))).toEqual([]);
  });

  it('counts a summary written before #921 from its inline IDs, then migrates it on the next write', async () => {
    const mem = in_memory_tenant_context();
    const repo = new S3OutlookManifestRepository();
    for (const manifest of CHAIN) await repo.save(mem.ctx, manifest);
    const legacy_rows = CHAIN.map((m) =>
      summarize_outlook_manifest(m, outlook_manifest_key(OWNER, m.snapshot_id)),
    );
    const stored = await load_snapshot_summaries(mem.ctx, OUTLOOK_SUMMARY_LAYOUT, OWNER);
    await write_snapshot_summaries(
      mem.ctx,
      OUTLOOK_SUMMARY_LAYOUT,
      OWNER,
      legacy_rows,
      stored?.etag,
    );
    for (const { snapshot_id } of CHAIN)
      await mem.ctx.storage.delete(outlook_id_set_key(OWNER, snapshot_id));
    expect(stored_summary(mem)).toContain('object_ids');
    const upgraded = fresh_context(mem);

    const before = await repo.list_snapshot_summaries(upgraded, OWNER);
    await repo.save(upgraded, run('s4', 4, ['f']));
    const after = await repo.list_snapshot_summaries(upgraded, OWNER);

    expect(counts_of(before.summaries)).toEqual(EXPECTED_COUNTS);
    expect(counts_of(after.summaries)).toEqual({ ...EXPECTED_COUNTS, s4: 5 });
    expect(stored_summary(mem)).not.toContain('object_ids');
    expect(mem.raw(outlook_id_set_key(OWNER, 's1'))).toBeDefined();
  });

  it('recounts the later rows when a snapshot in the middle of the chain is dropped', async () => {
    const { mem, repo } = await saved(CHAIN);
    await mem.ctx.storage.delete(outlook_manifest_key(OWNER, 's2'));

    await repo.forget_snapshot_summary(mem.ctx, OWNER, 's2');
    const listing = await repo.list_snapshot_summaries(mem.ctx, OWNER);

    // Without s2's d and e, the chain at s3 holds a and c.
    expect(counts_of(listing.summaries)).toEqual({ s1: 3, s3: 2 });
    expect(mem.raw(outlook_id_set_key(OWNER, 's2'))).toBeUndefined();
  });

  it('falls back to the manifest when a row has lost its ID-set object', async () => {
    const { mem, repo } = await saved(CHAIN);
    await mem.ctx.storage.delete(outlook_id_set_key(OWNER, 's1'));
    const later = fresh_context(mem);

    await repo.save(later, run('s4', 4, ['f']));
    const listing = await repo.list_snapshot_summaries(fresh_context(mem), OWNER);

    expect(counts_of(listing.summaries)).toEqual({ ...EXPECTED_COUNTS, s4: 5 });
    expect(mem.raw(outlook_id_set_key(OWNER, 's1'))).toBeDefined();
  });

  it('corrects the counts of a chain with a moved message on the first backup, reading it once', async () => {
    const { mem, repo } = await saved(MOVED_CHAIN);
    await store_as_before_1156(mem, { s1: 1, s2: 1, s3: 0 });
    const { ctx: upgraded, reads } = recording_context(mem);

    const before = await repo.list_snapshot_summaries(upgraded, OWNER);
    const reads_of_listing = reads.filter((key) => key.startsWith('manifests/'));
    await repo.save(upgraded, { ...run('s4', 4, []), unfinished_folder_ids: [] });
    const after = await repo.list_snapshot_summaries(fresh_context(mem), OWNER);
    const { ctx: next, reads: later_reads } = recording_context(mem);
    await repo.save(next, { ...run('s5', 5, ['n']), unfinished_folder_ids: [] });

    expect(counts_of(before.summaries)).toEqual({ s1: 1, s2: 1, s3: 0 });
    expect(reads_of_listing).toEqual([]);
    expect(counts_of(after.summaries)).toEqual({ s1: 1, s2: 1, s3: 1, s4: 1 });
    for (const { snapshot_id } of MOVED_CHAIN) {
      const key = outlook_manifest_key(OWNER, snapshot_id);
      expect(reads.filter((read) => read === key)).toHaveLength(1);
      expect(later_reads).not.toContain(key);
    }
  });

  it('writes no ID set for a run that lost its owner lease', async () => {
    const mem = in_memory_tenant_context();
    const leases = stub_owner_leases();
    const lost = await leases.leases.acquire(mem.ctx, {
      workload: 'outlook',
      owner_id: OWNER,
      operation: 'backup',
    });
    leases.fail_checks_with(
      new OwnerLeaseLostError({ workload: 'outlook', owner_id: OWNER }, 'lease lost'),
    );

    await expect(new S3OutlookManifestRepository().save(mem.ctx, CHAIN[0]!, lost)).rejects.toThrow(
      OwnerLeaseLostError,
    );

    expect(mem.raw(outlook_id_set_key(OWNER, 's1'))).toBeUndefined();
  });
});
