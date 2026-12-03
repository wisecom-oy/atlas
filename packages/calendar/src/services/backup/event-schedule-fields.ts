import type {
  CalendarEventEntry,
  CalendarRecurrenceSummary,
  GraphEventPayload,
} from '@wisecom/atlas-types';
import { is_record } from '@/services/shared/json-record';

/** The scheduling fields of a manifest entry: when the event happens and how it repeats. */
export type EventScheduleFields = Pick<
  CalendarEventEntry,
  'start_at' | 'end_at' | 'is_all_day' | 'recurrence'
>;

function string_or_undefined(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined;
}

/** A Graph `dateTimeTimeZone` value's `dateTime`, as Graph wrote it. */
function date_time_of(value: unknown): string | undefined {
  return is_record(value) ? string_or_undefined(value['dateTime']) : undefined;
}

/**
 * Graph's `recurrence`, reduced to its pattern type and interval and its range. Graph fills the
 * fields a range type does not use with placeholders (`endDate: "0001-01-01"` and
 * `numberOfOccurrences: 0` on a `noEnd` series), so only the field the type defines is kept.
 * A recurrence without a pattern type, interval, range type or start date is not summarised.
 */
export function summarise_recurrence(recurrence: unknown): CalendarRecurrenceSummary | undefined {
  if (!is_record(recurrence)) return undefined;
  const pattern = recurrence['pattern'];
  const range = recurrence['range'];
  if (!is_record(pattern) || !is_record(range)) return undefined;
  const pattern_type = string_or_undefined(pattern['type']);
  const interval = pattern['interval'];
  const range_type = string_or_undefined(range['type']);
  const start_date = string_or_undefined(range['startDate']);
  if (pattern_type === undefined || range_type === undefined || start_date === undefined) {
    return undefined;
  }
  if (typeof interval !== 'number' || !Number.isInteger(interval) || interval < 1) return undefined;
  const occurrences = range['numberOfOccurrences'];
  return {
    pattern_type,
    interval,
    range_type,
    start_date,
    end_date: range_type === 'endDate' ? string_or_undefined(range['endDate']) : undefined,
    number_of_occurrences:
      range_type === 'numbered' && typeof occurrences === 'number' ? occurrences : undefined,
    time_zone: string_or_undefined(range['recurrenceTimeZone']),
  };
}

/**
 * The entry's start, end, all-day flag and recurrence, from the `events/delta` item. The delta
 * request names no output zone, so start and end are UTC for every event type; the stored series
 * master is re-read in its own zone and would not give one zone across entries.
 */
export function event_schedule_fields(delta_event: GraphEventPayload): EventScheduleFields {
  const is_all_day = delta_event['isAllDay'];
  const recurrence =
    delta_event['type'] === 'seriesMaster'
      ? summarise_recurrence(delta_event['recurrence'])
      : undefined;
  return {
    start_at: date_time_of(delta_event['start']),
    end_at: date_time_of(delta_event['end']),
    is_all_day: typeof is_all_day === 'boolean' ? is_all_day : undefined,
    ...(recurrence === undefined ? {} : { recurrence }),
  };
}
