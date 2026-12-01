import { describe, expect, it } from 'vitest';
import { cancelled_dates, recurrence_rule } from '@/services/save/ical-recurrence';

const until = (end_date: string): string => `${end_date.replace(/-/g, '')}T215959Z`;
const no_end = { type: 'noEnd', startDate: '2026-01-01' };

function rule_for(pattern: Record<string, unknown>, range: Record<string, unknown> = no_end) {
  return recurrence_rule({ pattern, range }, until);
}

describe('recurrence_rule', () => {
  it.each([
    [{ type: 'daily', interval: 1 }, 'FREQ=DAILY'],
    [
      { type: 'weekly', interval: 2, daysOfWeek: ['tuesday'], firstDayOfWeek: 'sunday' },
      'FREQ=WEEKLY;INTERVAL=2;BYDAY=TU;WKST=SU',
    ],
    [{ type: 'absoluteMonthly', interval: 1, dayOfMonth: 15 }, 'FREQ=MONTHLY;BYMONTHDAY=15'],
    [
      { type: 'relativeMonthly', interval: 1, daysOfWeek: ['monday', 'friday'], index: 'last' },
      'FREQ=MONTHLY;BYDAY=MO,FR;BYSETPOS=-1',
    ],
    [
      { type: 'absoluteYearly', interval: 1, month: 12, dayOfMonth: 24 },
      'FREQ=YEARLY;BYMONTH=12;BYMONTHDAY=24',
    ],
    [
      { type: 'relativeYearly', interval: 1, month: 5, daysOfWeek: ['thursday'], index: 'second' },
      'FREQ=YEARLY;BYMONTH=5;BYDAY=TH;BYSETPOS=2',
    ],
  ])('maps %o', (pattern, expected) => {
    expect(rule_for(pattern)).toEqual({ rule: expected });
  });

  it('ends a numbered series with COUNT and a dated one with UNTIL', () => {
    const daily = { type: 'daily', interval: 1 };
    expect(rule_for(daily, { type: 'numbered', numberOfOccurrences: 10 }).rule).toBe(
      'FREQ=DAILY;COUNT=10',
    );
    expect(rule_for(daily, { type: 'endDate', endDate: '2026-06-30' }).rule).toBe(
      'FREQ=DAILY;UNTIL=20260630T215959Z',
    );
  });

  it('reports a pattern iCalendar has no form for instead of guessing', () => {
    expect(rule_for({ type: 'hebrewLunarYearly', interval: 1 })).toEqual({
      problem: 'recurrence pattern "hebrewLunarYearly" has no iCalendar form',
    });
    expect(rule_for({ type: 'weekly', interval: 1, daysOfWeek: [] }).problem).toMatch(/weekly/);
    expect(recurrence_rule(undefined, until).problem).toBe('series has no readable recurrence');
  });
});

describe('cancelled_dates', () => {
  it('reads the date at the end of each cancelled occurrence id', () => {
    expect(
      cancelled_dates({ cancelledOccurrences: ['OID.AAMk.2026-03-17', 'OID.AAMk.bad', 42] }),
    ).toEqual(['2026-03-17']);
  });
});
