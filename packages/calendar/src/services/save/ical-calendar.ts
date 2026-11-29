import {
  escape_text_value,
  join_content_lines,
} from '@wisecom/atlas-core/services/shared/content-line';
import { build_vtimezone } from '@/services/save/vtimezone';

/** The events one calendar's `.ics` collects while the save runs. */
export interface CalendarFileContent {
  readonly display_name: string;
  readonly components: string[];
  readonly zones: Set<string>;
}

/** An empty collector for one calendar. */
export function empty_calendar_file(display_name: string): CalendarFileContent {
  return { display_name, components: [], zones: new Set() };
}

/**
 * One calendar as an iCalendar document: `METHOD:PUBLISH`, a `VTIMEZONE` for every zone its events
 * name, then the events. `reference_year` picks the daylight saving rules the zones are written
 * with, normally the year the snapshot was taken.
 */
export function build_calendar_document(
  content: CalendarFileContent,
  reference_year: number,
): string {
  return join_content_lines([
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Wisecom//Atlas//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${escape_text_value(content.display_name)}`,
    ...[...content.zones].sort().flatMap((zone) => build_vtimezone(zone, reference_year)),
    ...content.components,
    'END:VCALENDAR',
  ]);
}
