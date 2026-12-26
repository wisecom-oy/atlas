import { availability_probe_of } from '@wisecom/atlas-core/services/shared/graph-traffic/graph-item-attribution';
import type {
  FullSnapshotBackupTally,
  FullSnapshotBackupTarget,
} from '@wisecom/atlas-core/services/backup/full-snapshot-backup-target';
import type {
  CalendarBackupSummary,
  CalendarConnector,
  CalendarDeltaCursor,
  CalendarDeltaCursorRepository,
  CalendarEventEntry,
  CalendarManifestRepository,
  CalendarRecord,
  CalendarSnapshotManifest,
  GraphCalendar,
} from '@wisecom/atlas-types';

import { CALENDAR_LOOP_NAMES, calendar_loop_steps } from '@/services/backup/backup-calendar-loop';
import {
  build_snapshot_manifest,
  EVENT_CHANGE_RULES,
  new_snapshot_id,
} from '@/services/backup/backup-snapshot';
import { is_backed_up_calendar } from '@/services/shared/backed-up-calendar';
import { full_snapshot_owner_ref } from '@wisecom/atlas-core/services/shared/full-snapshot/full-snapshot-mailbox-ref';
import { event_content_keys } from '@/services/shared/event-content-keys';
import { calendar_manifest_key } from '@/services/shared/storage-keys';

/** How the shared full-snapshot backup lists, syncs and records a mailbox's calendars. */
export type CalendarBackupTarget = FullSnapshotBackupTarget<
  CalendarSnapshotManifest,
  CalendarEventEntry,
  GraphCalendar,
  CalendarRecord,
  CalendarDeltaCursor,
  CalendarBackupSummary
>;

/** The summary of a run cancelled before it read anything. */
function empty_summary(): CalendarBackupSummary {
  return {
    calendars_scanned: 0,
    calendars_skipped: 0,
    events_changed: 0,
    events_removed: 0,
    objects_stored: 0,
    snapshot_created: false,
    warnings: [],
    attachments_skipped: 0,
    errors: [],
    healthy: true,
  };
}

/** The shared tally in the calendar summary's names; read-only calendars lead the warnings. */
function summarize(tally: FullSnapshotBackupTally<GraphCalendar>): CalendarBackupSummary {
  return {
    calendars_scanned: tally.scanned,
    calendars_skipped: tally.skipped.length,
    events_changed: tally.changed,
    events_removed: tally.removed,
    objects_stored: tally.objects_stored,
    snapshot_created: tally.snapshot_created,
    ...(tally.no_snapshot_reason !== undefined
      ? { no_snapshot_reason: tally.no_snapshot_reason }
      : {}),
    warnings: [
      ...tally.skipped.map((calendar) => `Calendar ${calendar.display_name} skipped: read-only`),
      ...tally.warnings,
    ],
    attachments_skipped: tally.attachments_skipped,
    errors: tally.errors,
    healthy: tally.healthy,
    ...(tally.unreadable_keys.length > 0 ? { unreadable_keys: [...tally.unreadable_keys] } : {}),
  };
}

function record_of(calendar: GraphCalendar): CalendarRecord {
  return {
    calendar_id: calendar.id,
    display_name: calendar.display_name,
    is_default: calendar.is_default,
  };
}

/**
 * The calendar backup target. Read-only calendars (Birthdays, read-only shares) are skipped, since
 * restore could not write them back, unless the previous snapshot holds them (#1132). A calendar
 * the previous snapshot holds and the listing leaves out is read directly before its events are
 * recorded as removed (#1075).
 */
export function calendar_backup_target(
  connector: CalendarConnector,
  manifests: CalendarManifestRepository,
  cursors: CalendarDeltaCursorRepository,
): CalendarBackupTarget {
  return {
    names: CALENDAR_LOOP_NAMES,
    probe_of: (mailbox) => availability_probe_of(connector, mailbox),
    store: {
      load_cursor: (ctx, mailbox_id) => cursors.load(ctx, mailbox_id),
      links_of: (cursor) => cursor.delta_link_by_calendar,
      snapshot_id_of: (cursor) => cursor.snapshot_id,
      build_cursor: ({ mailbox_id, links, updated_at, head_snapshot_id }) => ({
        mailbox_id,
        delta_link_by_calendar: links,
        updated_at,
        ...(head_snapshot_id !== undefined ? { snapshot_id: head_snapshot_id } : {}),
      }),
      save_cursor: (ctx, cursor) => cursors.save(ctx, cursor),
      find_latest: (ctx, mailbox_id) => manifests.find_latest_readable(ctx, mailbox_id),
      save_manifest: (ctx, manifest, lease) => manifests.save(ctx, manifest, lease),
    },
    containers: {
      list: (tenant_id, mailbox_id) =>
        connector.list_calendars(full_snapshot_owner_ref({ tenant_id, mailbox_id })),
      find_unlisted: (tenant_id, mailbox_id, calendar_id) =>
        connector.find_calendar(full_snapshot_owner_ref({ tenant_id, mailbox_id }), calendar_id),
      is_backed_up: is_backed_up_calendar,
      progress_label: (calendar) => calendar.display_name,
      record_of,
      container_records_of: (manifest) => manifest.calendars,
      record_id_of: (record) => record.calendar_id,
    },
    entry_changes: EVENT_CHANGE_RULES,
    manifest_key: calendar_manifest_key,
    content_keys_of: event_content_keys,
    build_loop_steps: (run) => calendar_loop_steps({ ...run, connector }),
    new_snapshot_id,
    build_manifest: build_snapshot_manifest,
    summarize,
    empty_summary,
  };
}
