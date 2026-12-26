import 'reflect-metadata';

import { describe, expect, it } from 'vitest';
import { MAILBOX, day, prune_rig, snapshot_id } from './prune-fixtures';

/** Issue #988: prune a mailbox's calendar snapshots, events and attachments only they referenced. */

describe('CalendarSnapshotPruneService', () => {
  it('removes old snapshots, their events, and attachments no kept event carries', async () => {
    const { ctx, service, agenda, minutes, old_meeting, meeting } = await prune_rig();

    const result = await service.prune_snapshots('tenant-1', MAILBOX, { before: day(2) });

    expect(result.removed_snapshot_ids).toEqual([snapshot_id(1)]);
    expect(result.deleted_objects).toBe(2);
    expect(await ctx.storage.exists(old_meeting.storage_key)).toBe(false);
    expect(await ctx.storage.exists(minutes.storage_key)).toBe(false);
    expect(await ctx.storage.exists(meeting.storage_key)).toBe(true);
    expect(await ctx.storage.exists(agenda.storage_key)).toBe(true);
  });

  it('changes nothing on a dry run', async () => {
    const { ctx, service, manifests, minutes } = await prune_rig();

    const result = await service.prune_snapshots('tenant-1', MAILBOX, {
      before: day(2),
      dry_run: true,
    });

    expect(result.removed_snapshot_ids).toEqual([snapshot_id(1)]);
    expect(result.deleted_objects).toBe(2);
    expect(await ctx.storage.exists(minutes.storage_key)).toBe(true);
    expect((await manifests.list_snapshot_summaries(ctx, MAILBOX)).summaries).toHaveLength(2);
  });
});
