import { describe, expect, it } from 'vitest';
import { build_event_components } from '@/services/save/ical-event';

const DTSTAMP = Date.UTC(2026, 10, 29);

/** A biweekly Tuesday series at 16:00 Helsinki time, with one moved and one cancelled occurrence. */
const SERIES = {
  id: 'master-1',
  type: 'seriesMaster',
  iCalUId: '040000008200E00074C5B7101A82E008',
  subject: 'Planning',
  start: { dateTime: '2026-09-15T16:00:00.0000000', timeZone: 'FLE Standard Time' },
  end: { dateTime: '2026-09-15T17:00:00.0000000', timeZone: 'FLE Standard Time' },
  recurrence: {
    pattern: { type: 'weekly', interval: 2, daysOfWeek: ['tuesday'], firstDayOfWeek: 'monday' },
    range: { type: 'endDate', startDate: '2026-09-15', endDate: '2026-12-31' },
  },
  exceptionOccurrences: [
    {
      id: 'occ-1',
      type: 'exception',
      subject: 'Planning (moved)',
      originalStart: '2026-11-10T14:00:00Z',
      start: { dateTime: '2026-11-17T16:00:00.0000000', timeZone: 'FLE Standard Time' },
      end: { dateTime: '2026-11-17T17:00:00.0000000', timeZone: 'FLE Standard Time' },
    },
  ],
  cancelledOccurrences: ['OID.master-1.2026-10-27'],
};

describe('build_event_components', () => {
  it('writes a series with RRULE, EXDATE and a RECURRENCE-ID for each changed occurrence', () => {
    const { lines, zones, problems } = build_event_components(SERIES, 'fallback', DTSTAMP);

    expect(problems).toEqual([]);
    expect(zones).toEqual(['Europe/Kiev', 'Europe/Kiev']);
    const vevents = lines.filter((line) => line === 'BEGIN:VEVENT');
    expect(vevents).toHaveLength(2);
    expect(lines).toEqual(
      expect.arrayContaining([
        'UID:040000008200E00074C5B7101A82E008',
        'DTSTAMP:20261129T000000Z',
        'DTSTART;TZID=Europe/Kiev:20260915T160000',
        'DTEND;TZID=Europe/Kiev:20260915T170000',
        // Graph's end date is inclusive in the series zone: 23:59:59 Helsinki is 21:59:59 UTC.
        'RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=TU;WKST=MO;UNTIL=20261231T215959Z',
        'EXDATE;TZID=Europe/Kiev:20261027T160000',
        'RECURRENCE-ID;TZID=Europe/Kiev:20261110T160000',
        'DTSTART;TZID=Europe/Kiev:20261117T160000',
        'SUMMARY:Planning (moved)',
      ]),
    );
  });

  it('writes a single instance Graph returned in UTC as UTC times', () => {
    const { lines, zones } = build_event_components(
      {
        id: 'e1',
        type: 'singleInstance',
        subject: 'Call',
        start: { dateTime: '2026-11-20T08:00:00.0000000', timeZone: 'UTC' },
        end: { dateTime: '2026-11-20T08:30:00.0000000', timeZone: 'UTC' },
      },
      'e1',
      DTSTAMP,
    );
    expect(lines).toEqual(
      expect.arrayContaining(['UID:e1', 'DTSTART:20261120T080000Z', 'DTEND:20261120T083000Z']),
    );
    expect(zones).toEqual([]);
  });

  it('writes an all-day event as dates', () => {
    const { lines } = build_event_components(
      {
        id: 'e2',
        isAllDay: true,
        start: { dateTime: '2026-08-05T00:00:00.0000000', timeZone: 'UTC' },
        end: { dateTime: '2026-08-06T00:00:00.0000000', timeZone: 'UTC' },
      },
      'e2',
      DTSTAMP,
    );
    expect(lines).toEqual(
      expect.arrayContaining(['DTSTART;VALUE=DATE:20260805', 'DTEND;VALUE=DATE:20260806']),
    );
  });

  it('writes an unknown zone as floating time and says so', () => {
    const { lines, problems } = build_event_components(
      {
        id: 'e3',
        start: { dateTime: '2026-08-05T09:00:00.0000000', timeZone: 'Customized Time Zone' },
        end: { dateTime: '2026-08-05T10:00:00.0000000', timeZone: 'Customized Time Zone' },
      },
      'e3',
      DTSTAMP,
    );
    expect(lines).toContain('DTSTART:20260805T090000');
    expect(problems).toEqual([
      'time zone "Customized Time Zone" is not recognised; its times are written as floating local time',
    ]);
  });

  it('keeps only the first occurrence of a pattern iCalendar cannot express, and says what is lost', () => {
    const { lines, problems } = build_event_components(
      { ...SERIES, recurrence: { pattern: { type: 'lunar' }, range: { type: 'noEnd' } } },
      'fallback',
      DTSTAMP,
    );
    expect(lines.filter((line) => line === 'BEGIN:VEVENT')).toHaveLength(1);
    expect(lines.some((line) => line.startsWith('RRULE') || line.startsWith('EXDATE'))).toBe(false);
    expect(problems).toEqual([
      'recurrence pattern "lunar" has no iCalendar form; the .ics holds only the first occurrence and 1 changed occurrence(s)',
    ]);
  });

  it('writes the organizer and attendees with their roles and responses', () => {
    const { lines } = build_event_components(
      {
        id: 'e4',
        start: { dateTime: '2026-08-05T09:00:00.0000000', timeZone: 'UTC' },
        organizer: { emailAddress: { name: 'Org, Anizer', address: 'org@example.com' } },
        attendees: [
          {
            type: 'optional',
            status: { response: 'tentativelyAccepted' },
            emailAddress: { name: 'Guest "G"', address: 'guest@example.com' },
          },
          { type: 'resource', emailAddress: { address: 'room@example.com' } },
          { type: 'required', emailAddress: { name: 'No address' } },
        ],
      },
      'e4',
      DTSTAMP,
    );
    expect(lines).toEqual(
      expect.arrayContaining([
        'ORGANIZER;CN="Org, Anizer":mailto:org@example.com',
        'ATTENDEE;ROLE=OPT-PARTICIPANT;PARTSTAT=TENTATIVE;CN="Guest G":mailto:guest@example.com',
        'ATTENDEE;CUTYPE=RESOURCE;ROLE=NON-PARTICIPANT;PARTSTAT=NEEDS-ACTION:mailto:room@example.com',
      ]),
    );
    expect(lines.filter((line) => line.startsWith('ATTENDEE'))).toHaveLength(2);
  });

  it('never lets a stored value start a new iCalendar line', () => {
    const { lines } = build_event_components(
      {
        id: 'e6',
        iCalUId: 'uid\r\nX-INJECTED:1',
        subject: 'Hi\r\nX-INJECTED:1',
        showAs: 'busy\r\nX-INJECTED:1',
        start: { dateTime: '2026-08-05T09:00:00.0000000', timeZone: 'UTC' },
        organizer: { emailAddress: { address: 'a@example.com\r\nX-INJECTED:1' } },
        onlineMeeting: { joinUrl: 'https://example.com\r\nX-INJECTED:1' },
      },
      'e6',
      DTSTAMP,
    );
    expect(
      lines
        .join('\r\n')
        .split('\r\n')
        .some((line) => line.startsWith('X-INJECTED')),
    ).toBe(false);
  });

  it('gives an HTML body as plain text and keeps the HTML for Outlook', () => {
    const { lines } = build_event_components(
      {
        id: 'e5',
        start: { dateTime: '2026-08-05T09:00:00.0000000', timeZone: 'UTC' },
        body: {
          contentType: 'html',
          content:
            '<html><head><style>p{}</style></head><body><p>Agenda &amp; notes</p><p>Line 2</p></body></html>',
        },
      },
      'e5',
      DTSTAMP,
    );
    expect(lines).toContain('DESCRIPTION:Agenda & notes\\nLine 2');
    expect(lines.some((line) => line.startsWith('X-ALT-DESC;FMTTYPE=text/html:<html>'))).toBe(true);
  });
});
