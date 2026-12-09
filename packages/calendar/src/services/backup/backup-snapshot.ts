import type { FullSnapshotManifestInput } from '@wisecom/atlas-core/services/backup/full-snapshot-backup-target';
import {
  new_full_snapshot_id,
  type EntryChangeRules,
} from '@wisecom/atlas-core/services/backup/full-snapshot-entry-changes';
import type {
  CalendarEventEntry,
  CalendarRecord,
  CalendarSnapshotManifest,
} from '@wisecom/atlas-types';

function attachment_keys(entry: CalendarEventEntry): string {
  return (entry.attachments ?? []).map((a) => a.storage_key).join('\n');
}

/** Whether two entries of the same stored event record different start, end, all-day or recurrence. */
function schedule_fields_differ(prior: CalendarEventEntry, entry: CalendarEventEntry): boolean {
  return (
    prior.start_at !== entry.start_at ||
    prior.end_at !== entry.end_at ||
    prior.is_all_day !== entry.is_all_day ||
    JSON.stringify(prior.recurrence ?? null) !== JSON.stringify(entry.recurrence ?? null)
  );
}

/**
 * How two entries of one event compare: changed when its calendar, body or attachments moved, and
 * refreshed when only its schedule fields differ, such as an entry written by 7.4.0 or earlier
 * that a full read fills in. A refreshed entry is not a changed event, but the snapshot is written.
 */
export const EVENT_CHANGE_RULES: EntryChangeRules<CalendarEventEntry> = {
  id_of: (entry) => entry.event_id,
  container_of: (entry) => entry.calendar_id,
  storage_key_of: (entry) => entry.storage_key,
  same_side_objects: (prior, entry) => attachment_keys(prior) === attachment_keys(entry),
  is_refreshed: schedule_fields_differ,
};

/** Builds a snapshot id of the form `cal-snap-<ms>-<hex>`. */
export function new_snapshot_id(now_ms: number): string {
  return new_full_snapshot_id('cal-snap-', now_ms);
}

/** Assembles a full, self-contained manifest from the final entry set. */
export function build_snapshot_manifest(
  input: FullSnapshotManifestInput<CalendarEventEntry, CalendarRecord>,
): CalendarSnapshotManifest {
  const total_size_bytes = input.entries.reduce(
    (sum, entry) =>
      sum + entry.size_bytes + (entry.attachments ?? []).reduce((s, a) => s + a.size_bytes, 0),
    0,
  );
  return {
    id: input.snapshot_id,
    tenant_id: input.tenant_id,
    mailbox_id: input.mailbox_id,
    snapshot_id: input.snapshot_id,
    created_at: input.created_at.toISOString(),
    total_events: input.entries.length,
    total_size_bytes,
    calendars: [...input.containers],
    entries: [...input.entries],
    ...(input.object_lock ? { object_lock: input.object_lock } : {}),
  };
}
