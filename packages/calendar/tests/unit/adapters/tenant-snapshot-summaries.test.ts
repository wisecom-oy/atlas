import { describe, expect, it } from 'vitest';
import type { CalendarSnapshotManifest } from '@wisecom/atlas-types';
import { in_memory_tenant_context } from '@wisecom/atlas-types/testing/tenant-context/in-memory-tenant-context';
import { S3CalendarManifestRepository } from '@/adapters/s3-calendar-manifest-repository.adapter';

/** Issue #990: storage usage reads every mailbox's calendar snapshots from their summary indexes. */

function manifest(mailbox_id: string, day: number, size: number): CalendarSnapshotManifest {
  const created_at = new Date(Date.UTC(2026, 0, day));
  const snapshot_id = `cal-snap-${created_at.getTime()}-aaaaaa`;
  return {
    id: snapshot_id,
    tenant_id: 'tenant-1',
    mailbox_id,
    snapshot_id,
    created_at: created_at.toISOString(),
    total_events: 0,
    total_size_bytes: size,
    calendars: [],
    entries: [],
  };
}

describe('S3CalendarManifestRepository.list_all_snapshot_summaries', () => {
  it('lists the snapshots of every mailbox without decrypting their manifests', async () => {
    const { ctx } = in_memory_tenant_context('tenant-1');
    const repo = new S3CalendarManifestRepository();
    await repo.save(ctx, manifest('00000000-0000-0000-0000-00000000000a', 1, 10));
    await repo.save(ctx, manifest('00000000-0000-0000-0000-00000000000a', 2, 20));
    await repo.save(ctx, manifest('00000000-0000-0000-0000-00000000000b', 1, 5));

    const listing = await repo.list_all_snapshot_summaries(ctx);

    expect(listing.unreadable_keys).toEqual([]);
    expect(
      listing.summaries
        .map((row) => [row.mailbox_id.slice(-1), row.total_size_bytes])
        .sort((a, b) => String(a).localeCompare(String(b))),
    ).toEqual([
      ['a', 10],
      ['a', 20],
      ['b', 5],
    ]);
  });
});
