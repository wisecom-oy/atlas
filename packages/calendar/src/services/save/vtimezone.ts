import {
  format_ical_local,
  format_utc_offset,
  utc_fields,
  zone_offset_minutes,
  type LocalDateTime,
} from '@/services/save/ical-time';

const DAY_MS = 86_400_000;
const MINUTE_MS = 60_000;
const WEEKDAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'] as const;
/** Years either side of the reference year an irregular zone's dated changes are listed for. */
const DATED_YEARS_BEFORE = 1;
const DATED_YEARS_AFTER = 10;

/** One change of a zone's UTC offset. */
interface OffsetChange {
  readonly epoch_ms: number;
  readonly offset_from: number;
  readonly offset_to: number;
}

/** A yearly change on the nth (or last, -1) given weekday of a month, at a wall-clock time. */
interface YearlyRule {
  readonly month: number;
  readonly weekday: number;
  readonly ordinal: number;
  readonly local: LocalDateTime;
}

/** Finds the minute an offset change happened between two instants a day or less apart. */
function locate_change(zone: string, before_ms: number, after_ms: number): number {
  const target = zone_offset_minutes(zone, after_ms);
  let low = before_ms;
  let high = after_ms;
  while (high - low > MINUTE_MS) {
    const middle = low + Math.floor((high - low) / 2 / MINUTE_MS) * MINUTE_MS;
    if (zone_offset_minutes(zone, middle) === target) high = middle;
    else low = middle;
  }
  return high;
}

/** Every offset change in [from_year, to_year], scanned a day at a time. */
function offset_changes(zone: string, from_year: number, to_year: number): OffsetChange[] {
  const changes: OffsetChange[] = [];
  const end = Date.UTC(to_year + 1, 0, 1);
  let instant = Date.UTC(from_year, 0, 1);
  let offset = zone_offset_minutes(zone, instant);
  while (instant < end) {
    const next = instant + DAY_MS;
    const next_offset = zone_offset_minutes(zone, next);
    if (next_offset !== offset) {
      changes.push({
        epoch_ms: locate_change(zone, instant, next),
        offset_from: offset,
        offset_to: next_offset,
      });
      offset = next_offset;
    }
    instant = next;
  }
  return changes;
}

/** The wall-clock time a change happens at, read in the offset it changes from. */
function local_before(change: OffsetChange): LocalDateTime {
  return utc_fields(change.epoch_ms + change.offset_from * MINUTE_MS);
}

function days_in_month(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function rule_of(change: OffsetChange): YearlyRule {
  const local = local_before(change);
  const weekday = new Date(Date.UTC(local.year, local.month - 1, local.day)).getUTCDay();
  const is_last = local.day + 7 > days_in_month(local.year, local.month);
  return { month: local.month, weekday, ordinal: is_last ? -1 : Math.ceil(local.day / 7), local };
}

/** The day of the month a rule falls on in a year. */
function rule_day(rule: YearlyRule, year: number): number {
  const first_weekday = new Date(Date.UTC(year, rule.month - 1, 1)).getUTCDay();
  const first = 1 + ((rule.weekday - first_weekday + 7) % 7);
  if (rule.ordinal > 0) return first + (rule.ordinal - 1) * 7;
  const last_day = days_in_month(year, rule.month);
  return first + Math.floor((last_day - first) / 7) * 7;
}

function same_rule(a: YearlyRule, b: YearlyRule): boolean {
  return (
    a.month === b.month &&
    a.weekday === b.weekday &&
    a.ordinal === b.ordinal &&
    a.local.hour === b.local.hour &&
    a.local.minute === b.local.minute
  );
}

function observance_kind(change: OffsetChange): 'STANDARD' | 'DAYLIGHT' {
  return change.offset_to > change.offset_from ? 'DAYLIGHT' : 'STANDARD';
}

function offset_lines(change: OffsetChange): string[] {
  return [
    `TZOFFSETFROM:${format_utc_offset(change.offset_from)}`,
    `TZOFFSETTO:${format_utc_offset(change.offset_to)}`,
  ];
}

/** An observance that repeats every year from 1970 by the rule the reference year follows. */
function yearly_observance(change: OffsetChange, rule: YearlyRule): string[] {
  const kind = observance_kind(change);
  const start: LocalDateTime = { ...rule.local, year: 1970, day: rule_day(rule, 1970) };
  const by_day = `${rule.ordinal}${WEEKDAYS[rule.weekday] ?? 'SU'}`;
  return [
    `BEGIN:${kind}`,
    `DTSTART:${format_ical_local(start)}`,
    `RRULE:FREQ=YEARLY;BYMONTH=${rule.month};BYDAY=${by_day}`,
    ...offset_lines(change),
    `END:${kind}`,
  ];
}

/** One observance per offset pair, its dates listed: for zones with no regular yearly rule. */
function dated_observances(changes: readonly OffsetChange[]): string[] {
  const groups = new Map<string, OffsetChange[]>();
  for (const change of changes) {
    const key = `${change.offset_from}/${change.offset_to}`;
    groups.set(key, [...(groups.get(key) ?? []), change]);
  }
  return [...groups.values()].flatMap((group) => {
    const [first, ...rest] = group;
    if (first === undefined) return [];
    const kind = observance_kind(first);
    return [
      `BEGIN:${kind}`,
      `DTSTART:${format_ical_local(local_before(first))}`,
      ...rest.map((change) => `RDATE:${format_ical_local(local_before(change))}`),
      ...offset_lines(first),
      `END:${kind}`,
    ];
  });
}

/** The reference year's changes as yearly rules, when the year before follows the same ones. */
function yearly_rules(zone: string, year: number): YearlyRule[] | undefined {
  const current = offset_changes(zone, year, year);
  const previous = offset_changes(zone, year - 1, year - 1);
  if (current.length !== 2 || previous.length !== 2) return undefined;
  const rules = current.map(rule_of);
  const repeats = previous.map(rule_of).every((rule, index) => {
    const expected = rules[index];
    return expected !== undefined && same_rule(rule, expected);
  });
  return repeats ? rules : undefined;
}

function observances(zone: string, reference_year: number): string[] {
  const rules = yearly_rules(zone, reference_year);
  if (rules !== undefined) {
    const changes = offset_changes(zone, reference_year, reference_year);
    return changes.flatMap((change, index) => {
      const rule = rules[index];
      return rule === undefined ? [] : yearly_observance(change, rule);
    });
  }
  const dated = offset_changes(
    zone,
    reference_year - DATED_YEARS_BEFORE,
    reference_year + DATED_YEARS_AFTER,
  );
  if (dated.length > 0) return dated_observances(dated);
  const offset = zone_offset_minutes(zone, Date.UTC(reference_year, 0, 1));
  return [
    'BEGIN:STANDARD',
    'DTSTART:19700101T000000',
    ...offset_lines({ epoch_ms: 0, offset_from: offset, offset_to: offset }),
    'END:STANDARD',
  ];
}

/**
 * A `VTIMEZONE` for an IANA zone, so a client that does not know the zone's name still places
 * times correctly. A zone that changes its offset twice a year on fixed weekdays, as most do, is
 * written as two yearly rules, the form Outlook reads. Any other zone lists its dated changes from
 * a year before the reference year to ten years after it.
 */
export function build_vtimezone(zone: string, reference_year: number): string[] {
  return ['BEGIN:VTIMEZONE', `TZID:${zone}`, ...observances(zone, reference_year), 'END:VTIMEZONE'];
}
