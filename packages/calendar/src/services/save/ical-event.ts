import { escape_text_value } from '@wisecom/atlas-core/services/shared/content-line';
import {
  date_time_property,
  event_clock,
  excluded_date_property,
  instant_property,
  start_local,
  until_formatter,
  type EventClock,
} from '@/services/save/ical-clock';
import { descriptive_properties } from '@/services/save/ical-event-properties';
import {
  cancelled_dates,
  exception_occurrences,
  recurrence_rule,
} from '@/services/save/ical-recurrence';
import { format_ical_utc } from '@/services/save/ical-time';

type JsonRecord = Readonly<Record<string, unknown>>;

/** The VEVENT components of one stored event, the zones they name, and what they could not hold. */
export interface EventComponents {
  readonly lines: string[];
  readonly zones: string[];
  readonly problems: string[];
}

/** What every VEVENT of one event shares. */
interface EventIdentity {
  readonly uid: string;
  readonly dtstamp: string;
}

function text_of(record: JsonRecord, field: string): string | undefined {
  const value = record[field];
  return typeof value === 'string' && value.trim() !== '' ? value : undefined;
}

function zones_of(clock: EventClock): string[] {
  if (clock.kind === 'zoned') return [clock.zone];
  return [];
}

/** `DTSTART` and `DTEND`, or undefined when the event has no readable start. */
function time_lines(event: JsonRecord, clock: EventClock): string[] | undefined {
  const start = date_time_property('DTSTART', clock, event['start']);
  if (start === undefined) return undefined;
  const end = date_time_property('DTEND', clock, event['end']);
  return [start, ...(end === undefined ? [] : [end])];
}

function component(identity: EventIdentity, timing: string[], event: JsonRecord): string[] {
  return [
    'BEGIN:VEVENT',
    `UID:${escape_text_value(identity.uid)}`,
    `DTSTAMP:${identity.dtstamp}`,
    ...timing,
    ...descriptive_properties(event),
    'END:VEVENT',
  ];
}

/** One changed occurrence, tied to the series by `UID` and `RECURRENCE-ID`. */
function exception_component(
  identity: EventIdentity,
  series_clock: EventClock,
  exception: JsonRecord,
  problems: string[],
): EventComponents {
  const original = Date.parse(text_of(exception, 'originalStart') ?? '');
  const clock = event_clock(exception);
  const timing = time_lines(exception, clock);
  if (Number.isNaN(original) || timing === undefined) {
    problems.push(
      'a changed occurrence has no readable original start; it is left out of the .ics',
    );
    return { lines: [], zones: [], problems: [] };
  }
  const recurrence_id = instant_property('RECURRENCE-ID', series_clock, original);
  return {
    lines: component(identity, [recurrence_id, ...timing], exception),
    zones: zones_of(clock),
    problems: [],
  };
}

/** The `RRULE` and `EXDATE` lines of a series master, plus its changed occurrences. */
function series_parts(
  identity: EventIdentity,
  master: JsonRecord,
  clock: EventClock,
  problems: string[],
): { recurrence: string[]; exceptions: EventComponents[] } {
  const exceptions = exception_occurrences(master);
  const rule = recurrence_rule(master['recurrence'], until_formatter(clock));
  if (rule.rule === undefined) {
    const left_out = exceptions.length > 0 ? ` and ${exceptions.length} changed occurrence(s)` : '';
    problems.push(`${rule.problem}; the .ics holds only the first occurrence${left_out}`);
    return { recurrence: [], exceptions: [] };
  }
  const series_start = start_local(master);
  const excluded =
    series_start === undefined
      ? []
      : cancelled_dates(master).flatMap(
          (date) => excluded_date_property(clock, date, series_start) ?? [],
        );
  return {
    recurrence: [`RRULE:${rule.rule}`, ...excluded],
    exceptions: exceptions.map((exception) =>
      exception_component(identity, clock, exception, problems),
    ),
  };
}

/**
 * The iCalendar components for one stored event: a single instance, or a series master with its
 * `RRULE`, its cancelled occurrences as `EXDATE` and each changed occurrence as its own VEVENT with
 * a `RECURRENCE-ID`. What iCalendar cannot hold is returned as problems; the stored JSON beside
 * the `.ics` keeps it.
 */
export function build_event_components(
  event: JsonRecord,
  fallback_uid: string,
  dtstamp_ms: number,
): EventComponents {
  const problems: string[] = [];
  const clock = event_clock(event);
  if (clock.kind === 'floating') {
    problems.push(
      `time zone "${clock.source_zone}" is not recognised; its times are written as floating local time`,
    );
  }
  const timing = time_lines(event, clock);
  if (timing === undefined) {
    problems.push('event has no readable start; it is left out of the .ics');
    return { lines: [], zones: [], problems };
  }
  const identity: EventIdentity = {
    uid: text_of(event, 'iCalUId') ?? text_of(event, 'uid') ?? fallback_uid,
    dtstamp: format_ical_utc(dtstamp_ms),
  };
  if (event['type'] !== 'seriesMaster') {
    return { lines: component(identity, timing, event), zones: zones_of(clock), problems };
  }
  const { recurrence, exceptions } = series_parts(identity, event, clock, problems);
  return {
    lines: [
      ...component(identity, [...timing, ...recurrence], event),
      ...exceptions.flatMap((exception) => exception.lines),
    ],
    zones: [...zones_of(clock), ...exceptions.flatMap((exception) => exception.zones)],
    problems,
  };
}
