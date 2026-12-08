import { describe, expect, it, vi } from 'vitest';
import type { HeldOwnerLease, TenantContext } from '@wisecom/atlas-types';
import { full_snapshot_quarantine_target } from '@/services/quarantine/full-snapshot-quarantine-target';

/** A key builder that, like the real ones, refuses a segment it would not write and lowercases. */
function manifest_key(mailbox_id: string, snapshot_id: string): string {
  if (mailbox_id.includes('..') || snapshot_id === '') throw new Error('unsafe segment');
  return `calendar/manifests/${mailbox_id.toLowerCase()}/${snapshot_id}.json`;
}

function target(): {
  readonly built: ReturnType<typeof full_snapshot_quarantine_target>;
  readonly forget: ReturnType<typeof vi.fn>;
} {
  const forget = vi.fn().mockResolvedValue(undefined);
  const built = full_snapshot_quarantine_target(
    {
      workload: 'calendar',
      label: 'Calendar',
      manifest_key,
      delta_cursor_key: (mailbox) => `calendar/_meta/${mailbox}/delta.json`,
    },
    { read_manifest_at: vi.fn(), forget_snapshot_summary: forget },
  );
  return { built, forget };
}

describe('full_snapshot_quarantine_target', () => {
  it('accepts only manifest keys the workload would write exactly as given', () => {
    const { built } = target();

    expect(built.kind_of('calendar/manifests/mbx-1/cal-snap-1.json')).toBe('manifest');
    expect(built.kind_of('contacts/manifests/mbx-1/ct-snap-1.json')).toBeUndefined();
    expect(built.kind_of('calendar/manifests/MBX-1/cal-snap-1.json')).toBeUndefined();
    expect(built.kind_of('calendar/manifests/../cal-snap-1.json')).toBeUndefined();
    expect(built.kind_of('calendar/data/mbx-1/abc')).toBeUndefined();
  });

  it('drops the mailbox cursor, then the moved snapshot summary row', async () => {
    const { built, forget } = target();
    const deleted: string[] = [];
    const ctx = {
      storage: { delete: (key: string) => Promise.resolve(void deleted.push(key)) },
    } as unknown as TenantContext;
    const lease = {} as HeldOwnerLease;

    await built.after_move?.(ctx, 'calendar/manifests/mbx-1/cal-snap-1.json', lease);

    expect(deleted).toEqual(['calendar/_meta/mbx-1/delta.json']);
    expect(forget).toHaveBeenCalledWith(ctx, 'mbx-1', 'cal-snap-1', lease);
    expect({ workload: built.workload, accepts: built.accepts }).toEqual({
      workload: 'Calendar',
      accepts: 'Calendar manifests',
    });
  });
});
