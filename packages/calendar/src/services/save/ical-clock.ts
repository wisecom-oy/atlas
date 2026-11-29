import {
  epoch_to_local,
  format_ical_date,
  format_ical_local,
  format_ical_utc,
  is_utc_zone,
  local_to_epoch,
  parse_graph_date_time,
  resolve_iana_zone,
  utc_fields,
  type LocalDateTime,
} from '@/services/save/ical-time';
import type { UntilFormatter } from '@/services/save/ical-recurrence';
import { is_record } from '@/services/shared/json-record';

type JsonRecord = Readonly<Record<string, unknown>>;

/**
 * How an event's times are written. An all-day event uses dates. A time Graph returned in UTC is
 * written in UTC. A time in a zone Atlas can resolve carries that zone, so a series keeps its
 * wall-clock time across daylight saving changes. A zone it cannot resolve, such as an Exchange
 * custom zone, is written as floating local time, which the reader's own zone then places.
 */
export type EventClock =
  | { readonly kind: 'date'; readonly zone?: string | undefined }
  | { readonly kind: 'utc' }
  | { readonly kind: 'zoned'; readonly zone: string }
  | { readonly kind: 'floating'; readonly source_zone: string };

function zone_name(value: unknown): string | undefined {
  if (!is_record(value)) return undefined;
  const zone = value['timeZone'];
  return typeof zone === 'string' && zone !== '' ? zone : undefined;
}

function local_of(value: unknown): LocalDateTime | undefined {
  if (!is_record(value)) return undefined;
  const date_time = value['dateTime'];
  return typeof date_time === 'string' ? parse_graph_date_time(date_time) : undefined;
}

/** The clock an event's start is written in. */
export function event_clock(event: JsonRecord): EventClock {
  const name = zone_name(event['start']) ?? 'UTC';
  const zone = is_utc_zone(name) ? undefined : resolve_iana_zone(name);
  if (event['isAllDay'] === true) return { kind: 'date', zone };
  if (is_utc_zone(name)) return { kind: 'utc' };
  return zone === undefined ? { kind: 'floating', source_zone: name } : { kind: 'zoned', zone };
}

function local_property(name: string, clock: EventClock, local: LocalDateTime): string {
  switch (clock.kind) {
    case 'date':
      return `${name};VALUE=DATE:${format_ical_date(local)}`;
    case 'utc':
      return `${name}:${format_ical_local(local)}Z`;
    case 'zoned':
      return `${name};TZID=${clock.zone}:${format_ical_local(local)}`;
    case 'floating':
      return `${name}:${format_ical_local(local)}`;
  }
}

/** `DTSTART` or `DTEND` from a Graph `dateTimeTimeZone`, in the event's clock. */
export function date_time_property(
  name: string,
  clock: EventClock,
  value: unknown,
): string | undefined {
  const local = local_of(value);
  return local === undefined ? undefined : local_property(name, clock, local);
}

/** The wall-clock start of an event, as Graph stored it. */
export function start_local(event: JsonRecord): LocalDateTime | undefined {
  return local_of(event['start']);
}

/** A property naming an instant, such as `RECURRENCE-ID`, in the event's clock. */
export function instant_property(name: string, clock: EventClock, epoch_ms: number): string {
  switch (clock.kind) {
    case 'date':
      return local_property(
        name,
        clock,
        clock.zone === undefined ? utc_fields(epoch_ms) : epoch_to_local(clock.zone, epoch_ms),
      );
    case 'utc':
    case 'floating':
      return `${name}:${format_ical_utc(epoch_ms)}`;
    case 'zoned':
      return local_property(name, clock, epoch_to_local(clock.zone, epoch_ms));
  }
}

/** An `EXDATE` for the occurrence on a date, at the series' own start time. */
export function excluded_date_property(
  clock: EventClock,
  date: string,
  series_start: LocalDateTime,
): string | undefined {
  const day = parse_graph_date_time(date);
  if (day === undefined) return undefined;
  const { hour, minute, second } = series_start;
  return local_property('EXDATE', clock, { ...day, hour, minute, second });
}

/**
 * Writes a Graph end date as `UNTIL`. Graph's end date is inclusive and in the series' zone, and
 * `UNTIL` must be a date for an all-day series and a UTC time for a zoned one.
 */
export function until_formatter(clock: EventClock): UntilFormatter {
  return (end_date) => {
    const day = parse_graph_date_time(end_date);
    if (day === undefined) return undefined;
    const end_of_day: LocalDateTime = { ...day, hour: 23, minute: 59, second: 59 };
    switch (clock.kind) {
      case 'date':
        return format_ical_date(day);
      case 'utc':
        return `${format_ical_local(end_of_day)}Z`;
      case 'zoned':
        return format_ical_utc(local_to_epoch(clock.zone, end_of_day));
      case 'floating':
        return format_ical_local(end_of_day);
    }
  };
}
