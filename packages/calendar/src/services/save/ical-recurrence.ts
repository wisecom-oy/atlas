import { is_record } from '@/services/shared/json-record';

type JsonRecord = Readonly<Record<string, unknown>>;

const WEEKDAY_CODES: Readonly<Record<string, string>> = {
  sunday: 'SU',
  monday: 'MO',
  tuesday: 'TU',
  wednesday: 'WE',
  thursday: 'TH',
  friday: 'FR',
  saturday: 'SA',
};

const WEEK_INDEX: Readonly<Record<string, number>> = {
  first: 1,
  second: 2,
  third: 3,
  fourth: 4,
  last: -1,
};

/** An `RRULE` value, or why the pattern has none. */
export type RecurrenceRule =
  | { readonly rule: string; readonly problem?: undefined }
  | { readonly rule?: undefined; readonly problem: string };

/** How the series' end date is written as `UNTIL`, which must match the form of `DTSTART`. */
export type UntilFormatter = (end_date: string) => string | undefined;

function positive_integer(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : undefined;
}

function weekdays(pattern: JsonRecord): string[] | undefined {
  const days = pattern['daysOfWeek'];
  if (!Array.isArray(days) || days.length === 0) return undefined;
  const codes = days.map((day) =>
    typeof day === 'string' ? WEEKDAY_CODES[day.toLowerCase()] : undefined,
  );
  return codes.every((code): code is string => code !== undefined) ? codes : undefined;
}

/** `BYDAY` plus `BYSETPOS` for "the first Monday" or "the last weekday". */
function relative_days(pattern: JsonRecord): string[] | undefined {
  const days = weekdays(pattern);
  const index = typeof pattern['index'] === 'string' ? WEEK_INDEX[pattern['index']] : 1;
  if (days === undefined || index === undefined) return undefined;
  return [`BYDAY=${days.join(',')}`, `BYSETPOS=${index}`];
}

/** The `FREQ` and `BY*` parts of a Graph pattern, or undefined when they cannot be built. */
function pattern_parts(pattern: JsonRecord): string[] | undefined {
  const month = positive_integer(pattern['month']);
  const day_of_month = positive_integer(pattern['dayOfMonth']);
  switch (pattern['type']) {
    case 'daily':
      return ['FREQ=DAILY'];
    case 'weekly': {
      const days = weekdays(pattern);
      const first =
        typeof pattern['firstDayOfWeek'] === 'string'
          ? WEEKDAY_CODES[pattern['firstDayOfWeek'].toLowerCase()]
          : undefined;
      if (days === undefined) return undefined;
      return [
        'FREQ=WEEKLY',
        `BYDAY=${days.join(',')}`,
        ...(first === undefined ? [] : [`WKST=${first}`]),
      ];
    }
    case 'absoluteMonthly':
      return day_of_month === undefined
        ? undefined
        : ['FREQ=MONTHLY', `BYMONTHDAY=${day_of_month}`];
    case 'relativeMonthly': {
      const relative = relative_days(pattern);
      return relative === undefined ? undefined : ['FREQ=MONTHLY', ...relative];
    }
    case 'absoluteYearly':
      return month === undefined || day_of_month === undefined
        ? undefined
        : ['FREQ=YEARLY', `BYMONTH=${month}`, `BYMONTHDAY=${day_of_month}`];
    case 'relativeYearly': {
      const relative = relative_days(pattern);
      return month === undefined || relative === undefined
        ? undefined
        : ['FREQ=YEARLY', `BYMONTH=${month}`, ...relative];
    }
    default:
      return undefined;
  }
}

/** The `COUNT` or `UNTIL` part of a Graph range; empty for a series with no end. */
function range_parts(range: JsonRecord, until: UntilFormatter): string[] | undefined {
  switch (range['type']) {
    case 'noEnd':
      return [];
    case 'numbered': {
      const count = positive_integer(range['numberOfOccurrences']);
      return count === undefined ? undefined : [`COUNT=${count}`];
    }
    case 'endDate': {
      const end_date = typeof range['endDate'] === 'string' ? until(range['endDate']) : undefined;
      return end_date === undefined ? undefined : [`UNTIL=${end_date}`];
    }
    default:
      return undefined;
  }
}

/** Describes a Graph pattern for a report line. */
function describe(value: unknown): string {
  return is_record(value) && typeof value['type'] === 'string' ? value['type'] : 'unknown';
}

/**
 * The `RRULE` for a series master's Graph `recurrence`. A pattern or range iCalendar cannot express
 * is reported instead, so the caller can say the `.ics` holds only the first occurrence.
 */
export function recurrence_rule(recurrence: unknown, until: UntilFormatter): RecurrenceRule {
  if (
    !is_record(recurrence) ||
    !is_record(recurrence['pattern']) ||
    !is_record(recurrence['range'])
  ) {
    return { problem: 'series has no readable recurrence' };
  }
  const pattern = pattern_parts(recurrence['pattern']);
  if (pattern === undefined) {
    return {
      problem: `recurrence pattern "${describe(recurrence['pattern'])}" has no iCalendar form`,
    };
  }
  const range = range_parts(recurrence['range'], until);
  if (range === undefined) {
    return { problem: `recurrence range "${describe(recurrence['range'])}" has no iCalendar form` };
  }
  const interval = positive_integer(recurrence['pattern']['interval']) ?? 1;
  const [frequency, ...by_parts] = pattern;
  return {
    rule: [
      frequency,
      ...(interval > 1 ? [`INTERVAL=${interval}`] : []),
      ...by_parts,
      ...range,
    ].join(';'),
  };
}

/** `OID.<master id>.<yyyy-mm-dd>`: the date of a cancelled occurrence in the series' zone. */
const CANCELLED_OCCURRENCE = /\.(\d{4}-\d{2}-\d{2})$/;

/** The dates of a series master's cancelled occurrences, as `yyyy-mm-dd`. */
export function cancelled_dates(master: JsonRecord): string[] {
  const cancelled = master['cancelledOccurrences'];
  if (!Array.isArray(cancelled)) return [];
  return cancelled.flatMap((occurrence) => {
    const date =
      typeof occurrence === 'string' ? CANCELLED_OCCURRENCE.exec(occurrence)?.[1] : undefined;
    return date === undefined ? [] : [date];
  });
}

/** A series master's changed occurrences, as Graph beta expands them. */
export function exception_occurrences(master: JsonRecord): JsonRecord[] {
  const exceptions = master['exceptionOccurrences'];
  return Array.isArray(exceptions) ? exceptions.filter(is_record) : [];
}
