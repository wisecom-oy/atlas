import { describe, expect, it } from 'vitest';
import { UnreadableContentError } from '@wisecom/atlas-types';
import {
  select_older_snapshots,
  visit_chain_manifests,
  type ChainManifestRow,
} from '@/services/shared/snapshot-manifests/chain-manifest-reads';

function snapshot(
  snapshot_id: string,
  created_at: string,
): {
  readonly snapshot_id: string;
  readonly created_at: Date;
} {
  return { snapshot_id, created_at: new Date(created_at) };
}

describe('select_older_snapshots', () => {
  const snap1 = snapshot('snap-1', '2026-01-01');
  const snap2 = snapshot('snap-2', '2026-02-01');
  const snap3 = snapshot('snap-3', '2026-03-01');

  it('returns every snapshot older than the target, newest first, without the target', () => {
    expect(select_older_snapshots([snap1, snap3, snap2], snap3)).toEqual([snap2, snap1]);
  });

  it('excludes snapshots newer than the target, so an old snapshot stays a point in time', () => {
    expect(select_older_snapshots([snap1, snap2, snap3], snap2)).toEqual([snap1]);
  });

  it('includes another snapshot taken at the same instant as the target', () => {
    const tie = snapshot('snap-tie', '2026-02-01');

    expect(select_older_snapshots([tie, snap2, snap1], snap2)).toEqual([tie, snap1]);
  });

  it('keeps the listed order of snapshots taken at the same instant', () => {
    const a = snapshot('snap-a', '2026-01-15');
    const b = snapshot('snap-b', '2026-01-15');

    expect(select_older_snapshots([a, snap1, b], snap3)).toEqual([a, b, snap1]);
  });
});

function rows(...entry_counts: number[]): ChainManifestRow[] {
  return entry_counts.map((entry_count, i) => ({ manifest_key: `key-${i}`, entry_count }));
}

/** Records when each manifest is read and visited. */
function recorder(damaged: Readonly<Record<string, Error | undefined>> = {}) {
  const events: string[] = [];
  const read = async (key: string): Promise<string | undefined> => {
    events.push(`read ${key}`);
    if (!(key in damaged)) return key;
    const failure = damaged[key];
    if (failure) throw failure;
    return undefined;
  };
  const visit = (manifest: string): void => {
    events.push(`visit ${manifest}`);
  };
  return { events, read, visit };
}

function visited(events: readonly string[]): string[] {
  return events.filter((event) => event.startsWith('visit ')).map((event) => event.slice(6));
}

describe('visit_chain_manifests', () => {
  it('reads a large manifest only after the ones before it were visited (issue #1169)', async () => {
    const { events, read, visit } = recorder();

    await visit_chain_manifests(rows(200_000, 200_000, 200_000), read, visit);

    expect(events).toEqual([
      'read key-0',
      'visit key-0',
      'read key-1',
      'visit key-1',
      'read key-2',
      'visit key-2',
    ]);
  });

  it('holds no more read manifests at once than their entries allow', async () => {
    const { events, read, visit } = recorder();

    await visit_chain_manifests(rows(...Array.from({ length: 30 }, () => 6_000)), read, visit);

    let held = 0;
    let most_held = 0;
    for (const event of events) {
      held += event.startsWith('read ') ? 1 : -1;
      most_held = Math.max(most_held, held);
    }
    expect(most_held).toBe(3);
  });

  it('reads small manifests eight at a time', async () => {
    const { events, read, visit } = recorder();

    await visit_chain_manifests(rows(...Array.from({ length: 10 }, () => 1)), read, visit);

    expect(events.findIndex((event) => event.startsWith('visit '))).toBe(8);
  });

  it('visits in the order of the rows when a later read finishes first', async () => {
    const seen: string[] = [];
    const read = async (key: string): Promise<string> => {
      await new Promise((resolve) => setTimeout(resolve, key === 'key-0' ? 20 : 0));
      return key;
    };

    await visit_chain_manifests(rows(1, 1, 1), read, (manifest) => seen.push(manifest));

    expect(seen).toEqual(['key-0', 'key-1', 'key-2']);
  });

  it('names every damaged and every missing manifest, and visits none after the first', async () => {
    const damage = new UnreadableContentError('damaged');
    const { events, read, visit } = recorder({ 'key-1': undefined, 'key-3': damage });

    const refusals = await visit_chain_manifests(rows(1, 1, 1, 1, 1), read, visit);

    expect(refusals).toEqual({ refused_keys: ['key-3', 'key-1'], first_error: damage });
    expect(visited(events)).toEqual(['key-0']);
  });

  it('rejects with a failure that is not damage, such as storage being unreachable', async () => {
    const outage = new Error('ECONNREFUSED');
    const { read, visit } = recorder({ 'key-1': outage });

    await expect(visit_chain_manifests(rows(1, 1, 1), read, visit)).rejects.toBe(outage);
  });
});
