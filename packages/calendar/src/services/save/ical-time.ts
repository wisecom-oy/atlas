import { WINDOWS_TO_IANA_ZONE } from '@/services/save/windows-time-zones';

/** A wall-clock date and time with no zone attached. */
export interface LocalDateTime {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly hour: number;
  readonly minute: number;
  readonly second: number;
}

const MINUTE_MS = 60_000;
const UTC_NAMES = new Set(['UTC', 'Etc/UTC', 'Etc/GMT', 'GMT', 'tzone://Microsoft/Utc']);

/** Whether a Graph time zone name means UTC. */
export function is_utc_zone(name: string): boolean {
  return UTC_NAMES.has(name);
}

/**
 * The IANA zone for a Graph time zone name: a Windows name through the CLDR table, or an IANA name
 * as it is. Undefined when neither resolves, such as an Exchange custom zone.
 */
export function resolve_iana_zone(name: string): string | undefined {
  const candidate = Object.hasOwn(WINDOWS_TO_IANA_ZONE, name) ? WINDOWS_TO_IANA_ZONE[name] : name;
  if (candidate === undefined || candidate === '') return undefined;
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone: candidate }).resolvedOptions().timeZone;
  } catch {
    return undefined;
  }
}

const formatters = new Map<string, Intl.DateTimeFormat>();

function wall_clock_formatter(zone: string): Intl.DateTimeFormat {
  let formatter = formatters.get(zone);
  if (formatter === undefined) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    formatters.set(zone, formatter);
  }
  return formatter;
}

/** The zone's offset from UTC at an instant, in minutes east of Greenwich. */
export function zone_offset_minutes(zone: string, epoch_ms: number): number {
  const parts = wall_clock_formatter(zone).formatToParts(new Date(epoch_ms));
  const part = (type: Intl.DateTimeFormatPartTypes): number =>
    Number(parts.find((candidate) => candidate.type === type)?.value ?? '0');
  const wall_ms = Date.UTC(
    part('year'),
    part('month') - 1,
    part('day'),
    part('hour'),
    part('minute'),
    part('second'),
  );
  return Math.round((wall_ms - Math.floor(epoch_ms / 1000) * 1000) / MINUTE_MS);
}

function wall_ms(local: LocalDateTime): number {
  return Date.UTC(local.year, local.month - 1, local.day, local.hour, local.minute, local.second);
}

/** The instant a wall-clock time in a zone names. A time skipped by a DST change moves forward. */
export function local_to_epoch(zone: string, local: LocalDateTime): number {
  const naive = wall_ms(local);
  const first = naive - zone_offset_minutes(zone, naive) * MINUTE_MS;
  return naive - zone_offset_minutes(zone, first) * MINUTE_MS;
}

/** The wall-clock time an instant shows in a zone. */
export function epoch_to_local(zone: string, epoch_ms: number): LocalDateTime {
  return utc_fields(epoch_ms + zone_offset_minutes(zone, epoch_ms) * MINUTE_MS);
}

/** The UTC calendar fields of an instant. */
export function utc_fields(epoch_ms: number): LocalDateTime {
  const date = new Date(epoch_ms);
  return {
    year: date.getUTCFullYear(),
    month: date.getUTCMonth() + 1,
    day: date.getUTCDate(),
    hour: date.getUTCHours(),
    minute: date.getUTCMinutes(),
    second: date.getUTCSeconds(),
  };
}

const GRAPH_DATE_TIME = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2}))?)?/;

/** Reads the wall-clock part of a Graph `dateTime` such as `2026-03-10T08:00:00.0000000`. */
export function parse_graph_date_time(value: string): LocalDateTime | undefined {
  const match = GRAPH_DATE_TIME.exec(value);
  if (match === null) return undefined;
  const [, year, month, day, hour, minute, second] = match;
  return {
    year: Number(year),
    month: Number(month),
    day: Number(day),
    hour: Number(hour ?? '0'),
    minute: Number(minute ?? '0'),
    second: Number(second ?? '0'),
  };
}

function pad(value: number, width = 2): string {
  return String(value).padStart(width, '0');
}

/** `YYYYMMDD`, the iCalendar DATE form. */
export function format_ical_date(local: LocalDateTime): string {
  return `${pad(local.year, 4)}${pad(local.month)}${pad(local.day)}`;
}

/** `YYYYMMDDTHHMMSS`, the iCalendar local DATE-TIME form. */
export function format_ical_local(local: LocalDateTime): string {
  return `${format_ical_date(local)}T${pad(local.hour)}${pad(local.minute)}${pad(local.second)}`;
}

/** `YYYYMMDDTHHMMSSZ`, the iCalendar UTC DATE-TIME form. */
export function format_ical_utc(epoch_ms: number): string {
  return `${format_ical_local(utc_fields(epoch_ms))}Z`;
}

/** `+HHMM` or `-HHMM`, the iCalendar UTC-OFFSET form. */
export function format_utc_offset(offset_minutes: number): string {
  const sign = offset_minutes < 0 ? '-' : '+';
  const magnitude = Math.abs(offset_minutes);
  return `${sign}${pad(Math.floor(magnitude / 60))}${pad(magnitude % 60)}`;
}
