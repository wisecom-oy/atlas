import type {
  ContainerLoopNames,
  ContainerLoopSteps,
} from '@wisecom/atlas-core/services/backup/full-snapshot-container-loop';
import type { CalendarEventEntry, GraphCalendar } from '@wisecom/atlas-types';

import { type CalendarSyncDeps, sync_calendar } from '@/services/backup/backup-calendar-sync';

/** How the shared container loop names calendars. */
export const CALENDAR_LOOP_NAMES: ContainerLoopNames = {
  workload: 'calendar',
  container_label: 'Calendar',
  item_noun: 'event',
};

/** The per-calendar steps of one run: a delta sync of each calendar on top of its previous events. */
export function calendar_loop_steps(
  deps: CalendarSyncDeps,
): ContainerLoopSteps<GraphCalendar, CalendarEventEntry> {
  return { sync: (calendar, base, read_link) => sync_calendar(deps, calendar, base, read_link) };
}
