import type {
  ContainerLoopNames,
  ContainerLoopSteps,
} from '@wisecom/atlas-core/services/backup/full-snapshot-container-loop';
import type { CalendarEventEntry, GraphCalendar } from '@wisecom/atlas-types';

import { type CalendarSyncDeps, sync_calendar } from '@/services/backup/backup-calendar-sync';

/**
 * How the shared container loop names calendars. A calendar whose sync threw while the run was
 * being cancelled still reports its progress event, as it did before the loop was shared.
 */
export const CALENDAR_LOOP_NAMES: ContainerLoopNames = {
  workload: 'calendar',
  container_label: 'Calendar',
  item_noun: 'event',
  progress_after_cancelled_sync: true,
};

/** The per-calendar steps of one run: a delta sync of each calendar on top of its previous events. */
export function calendar_loop_steps(
  deps: CalendarSyncDeps,
): ContainerLoopSteps<GraphCalendar, CalendarEventEntry> {
  return {
    should_interrupt: deps.should_interrupt,
    sync: (calendar, base, read_link) => sync_calendar(deps, calendar, base, read_link),
    id_of: (entry) => entry.event_id,
    container_of: (entry) => entry.calendar_id,
  };
}
