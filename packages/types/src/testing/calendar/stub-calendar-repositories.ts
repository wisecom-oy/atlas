import type { ReadableSnapshotSummaries } from '@/ports/storage/readable-listing.port';
import type { CalendarSnapshotSummary } from '@/domain/shared/snapshot-summary';
import type { CalendarDeltaCursor, CalendarSnapshotManifest } from '@/domain/calendar/manifest';
import type {
  CalendarDeltaCursorRepository,
  CalendarManifestRepository,
} from '@/ports/calendar/repository.port';

/** Manifest repository that keeps every saved manifest in memory; latest is the last one saved. */
export interface MemoryCalendarManifests extends CalendarManifestRepository {
  readonly saved: CalendarSnapshotManifest[];
}

/** An in-memory manifest repository seeded with `initial`, oldest first. */
export function memory_calendar_manifests(
  initial: CalendarSnapshotManifest[] = [],
): MemoryCalendarManifests {
  const saved = [...initial];
  const list_summaries = async (): Promise<ReadableSnapshotSummaries<CalendarSnapshotSummary>> => ({
    summaries: [...saved].reverse().map((m) => ({
      snapshot_id: m.snapshot_id,
      created_at: new Date(m.created_at),
      manifest_key: `calendar/manifests/${m.mailbox_id}/${m.snapshot_id}.json`,
      entry_count: m.entries.length,
      total_size_bytes: m.total_size_bytes,
      mailbox_id: m.mailbox_id,
      total_events: m.total_events,
    })),
    unreadable_keys: [],
  });
  return {
    saved,
    save: async (_ctx, manifest): Promise<void> => {
      saved.push(manifest);
    },
    find_by_snapshot: async (_ctx, _mailbox, snapshot_id) =>
      saved.find((m) => m.snapshot_id === snapshot_id),
    find_latest_readable: async () => ({ manifest: saved.at(-1), unreadable_keys: [] }),
    list_readable_snapshots_by_mailbox: async () => ({
      manifests: [...saved].reverse(),
      unreadable_keys: [],
    }),
    list_snapshot_summaries: async () => list_summaries(),
    list_all_snapshot_summaries: async () => list_summaries(),
    forget_snapshot_summary: async () => undefined,
    read_manifest_at: async (_ctx, key) =>
      saved.find((m) => key.endsWith(`/${m.snapshot_id}.json`)),
  };
}

/** Cursor repository that keeps every saved cursor in memory; latest is the last one saved. */
export interface MemoryCalendarCursors extends CalendarDeltaCursorRepository {
  readonly saved: CalendarDeltaCursor[];
}

/** An in-memory cursor repository seeded with `initial` when one is given. */
export function memory_calendar_cursors(initial?: CalendarDeltaCursor): MemoryCalendarCursors {
  const saved: CalendarDeltaCursor[] = initial === undefined ? [] : [initial];
  return {
    saved,
    load: async () => saved.at(-1),
    save: async (_ctx, cursor): Promise<void> => {
      saved.push(cursor);
    },
  };
}
