import type {
  FullSnapshotRestoreEntrySteps,
  FullSnapshotRestoreRun,
  FullSnapshotRestoreTarget,
  RestoreContainerMapping,
} from '@wisecom/atlas-core/services/restore/full-snapshot-restore-target';
import type {
  CalendarConnector,
  CalendarEventEntry,
  CalendarManifestRepository,
  CalendarRecord,
  CalendarSnapshotManifest,
  GraphEventPayload,
} from '@wisecom/atlas-types';

import {
  calendars_holding,
  map_source_calendars,
} from '@/services/restore/restore-calendar-mapper';
import {
  type EntryOutcome,
  type ExistingEvents,
  restore_entry,
  type RestoreWriteDeps,
} from '@/services/restore/restore-event-writer';
import { pending_tag_of, source_ical_uid_of, source_tag_of } from '@/services/shared/source-tag';
import { full_snapshot_target_ref } from '@wisecom/atlas-core/services/shared/full-snapshot/full-snapshot-mailbox-ref';

/** How the shared full-snapshot restore reads, maps and writes a calendar snapshot. */
export type CalendarRestoreTarget = FullSnapshotRestoreTarget<
  CalendarSnapshotManifest,
  CalendarEventEntry,
  CalendarRecord,
  ExistingEvents,
  EntryOutcome
>;

function describe_entry(entry: CalendarEventEntry): string {
  const label = entry.subject ? `"${entry.subject}" (${entry.event_id})` : entry.event_id;
  return `Event ${label}`;
}

/** Indexes the events a target calendar already holds, in the terms restore uses to skip one. */
function index_existing_events(events: readonly GraphEventPayload[]): ExistingEvents {
  const existing: ExistingEvents = {
    ical_uids: new Set(),
    source_ids: new Set(),
    incomplete: new Map(),
  };
  for (const event of events) {
    if (typeof event['iCalUId'] === 'string') existing.ical_uids.add(event['iCalUId']);
    const source = source_tag_of(event);
    if (source !== undefined) existing.source_ids.add(source);
    const restored_uid = source_ical_uid_of(event);
    if (restored_uid !== undefined) existing.ical_uids.add(restored_uid);
    const pending = pending_tag_of(event);
    if (pending !== undefined) existing.incomplete.set(pending, event.id);
  }
  return existing;
}

/** The parts a restored event left out, one line each; a skipped event has none. */
function partial_error_lines(entry: CalendarEventEntry, outcome: EntryOutcome): string[] {
  if (outcome.status === 'skipped') return [];
  return outcome.partial_errors.map(
    (partial) => `${describe_entry(entry)} restored, but ${partial}`,
  );
}

/** The per-event steps of one run: index a target calendar, then write each event into it. */
function event_restore_steps(
  connector: CalendarConnector,
  run: FullSnapshotRestoreRun<CalendarSnapshotManifest>,
): FullSnapshotRestoreEntrySteps<CalendarEventEntry, ExistingEvents, EntryOutcome> {
  const deps: RestoreWriteDeps = {
    ctx: run.ctx,
    connector,
    tenant_id: run.tenant_id,
    target_mailbox_id: run.target_mailbox_id,
  };
  return {
    container_of: (entry) => entry.calendar_id,
    list_existing: async (calendar_id) =>
      index_existing_events(
        await connector.list_calendar_events(full_snapshot_target_ref(run), calendar_id),
      ),
    restore_entry: (entry, calendar_id, existing) =>
      restore_entry(deps, entry, calendar_id, existing),
    describe_entry,
    partial_error_lines,
  };
}

/**
 * The calendar restore target: calendars map by name onto the target mailbox, and an event is
 * skipped when the target calendar already holds its iCalUId or an earlier restore's tagged copy.
 */
export function calendar_restore_target(
  connector: CalendarConnector,
  manifests: CalendarManifestRepository,
): CalendarRestoreTarget {
  return {
    names: { workload: 'calendar', item: 'event', items: 'events', container: 'calendar' },
    selector: { id_of: (entry) => entry.event_id, noun: 'event' },
    find_manifest: (ctx, mailbox_id, snapshot_id) =>
      manifests.find_by_snapshot(ctx, mailbox_id, snapshot_id),
    containers_of: (manifest) => manifest.calendars,
    containers_holding: calendars_holding,
    map_containers: async (target_mailbox, calendars): Promise<RestoreContainerMapping> => {
      const mapping = await map_source_calendars(connector, target_mailbox, calendars);
      return {
        target_by_source: mapping.target_by_source,
        created: mapping.calendars_created,
        errors: mapping.errors,
      };
    },
    build_entry_steps: (run) => event_restore_steps(connector, run),
  };
}
