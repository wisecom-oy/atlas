import type { ManifestObjectLockPolicy } from '@/domain/outlook/manifest';

/** A calendar as captured in a snapshot. Restore lines calendars up by display name; the default calendar maps to the target's default. */
export interface CalendarRecord {
  readonly calendar_id: string;
  readonly display_name: string;
  readonly is_default: boolean;
}

/** One file attachment of an event, stored as its own content-addressed encrypted object. */
export interface CalendarAttachmentRecord {
  readonly attachment_id: string;
  readonly name: string;
  readonly content_type?: string | undefined;
  readonly is_inline: boolean;
  /** The `cid:` name the event body uses for an inline image; restore must send it back. */
  readonly content_id?: string | undefined;
  readonly storage_key: string;
  readonly checksum: string;
  readonly size_bytes: number;
}

/**
 * A series master's Graph `recurrence`, reduced to what tells whether the series can have an
 * occurrence in a date window. It does not expand the series: days of the week, day of month and
 * exceptions stay in the stored event.
 */
export interface CalendarRecurrenceSummary {
  /** Graph `pattern.type`: `daily`, `weekly`, `absoluteMonthly`, `relativeMonthly`, `absoluteYearly` or `relativeYearly`. */
  readonly pattern_type: string;
  /** How many days, weeks, months or years separate occurrences. */
  readonly interval: number;
  /** Graph `range.type`: `endDate`, `noEnd` or `numbered`. */
  readonly range_type: string;
  /** Date of the first occurrence, `YYYY-MM-DD` in `time_zone`. */
  readonly start_date: string;
  /** Last date an occurrence can fall on, inclusive, `YYYY-MM-DD` in `time_zone`. Only for `endDate`. */
  readonly end_date?: string | undefined;
  /** How many occurrences the series has. Only for `numbered`. */
  readonly number_of_occurrences?: number | undefined;
  /** Graph `range.recurrenceTimeZone`: the Windows or IANA zone the range dates are in. */
  readonly time_zone?: string | undefined;
}

/**
 * One event in a snapshot: a single instance or a recurring series master. A series master's
 * stored JSON carries its `exceptionOccurrences` and `cancelledOccurrences`, with start and end
 * in the series' own time zone so the recurrence expands the same way after restore.
 *
 * `start_at`, `end_at`, `is_all_day` and `recurrence` come from the Graph `events/delta` read and
 * are absent on entries written by 7.4.0 or earlier. An unchanged event carries its entry forward,
 * so it gains them only when it changes or on a full backup.
 */
export interface CalendarEventEntry {
  readonly event_id: string;
  readonly calendar_id: string;
  /** Graph `type`: `singleInstance` or `seriesMaster`. */
  readonly event_type: string;
  readonly subject?: string | undefined;
  /**
   * Graph `start.dateTime` in UTC, with no offset or `Z` (`2026-12-10T08:00:00.0000000`). For a
   * series master it is the series start, the first occurrence. For an all-day event it is
   * midnight of the event's first date, a calendar date rather than a converted instant.
   * `readEvent(...).event.start` of a single instance holds the same value with `timeZone: "UTC"`.
   * Of a series master it holds the same instant in the series zone that `event.start.timeZone`
   * names, or for an all-day series the same midnight date.
   */
  readonly start_at?: string | undefined;
  /**
   * Graph `end.dateTime`, in the same form and zone as `start_at`. For an all-day event it is
   * midnight after the last date, so the end date is exclusive.
   */
  readonly end_at?: string | undefined;
  /** Graph `isAllDay`. */
  readonly is_all_day?: boolean | undefined;
  /** The series' recurrence range and pattern. Only on series masters. */
  readonly recurrence?: CalendarRecurrenceSummary | undefined;
  readonly last_modified_at?: string | undefined;
  readonly storage_key: string;
  readonly checksum: string;
  readonly size_bytes: number;
  readonly attachments?: readonly CalendarAttachmentRecord[] | undefined;
}

/**
 * A full, self-contained view of a mailbox's calendars at backup time. Like contacts there is no
 * chain to fold: each snapshot lists every calendar and event, and unchanged events point at the
 * same content-addressed objects as the previous snapshot.
 */
export interface CalendarSnapshotManifest {
  readonly id: string;
  readonly tenant_id: string;
  readonly mailbox_id: string;
  readonly snapshot_id: string;
  readonly created_at: string;
  readonly total_events: number;
  readonly total_size_bytes: number;
  readonly calendars: readonly CalendarRecord[];
  readonly entries: readonly CalendarEventEntry[];
  /**
   * The Object Lock retention the run stamped on the objects it wrote: the mode and days it
   * requested, and the mode and retain-until instant it applied. Absent when the run requested
   * none, and on manifests written by 7.3.0 or earlier, which readers treat as "not recorded" (#987).
   */
  readonly object_lock?: ManifestObjectLockPolicy | undefined;
}

/** Per-calendar Graph event delta links, persisted between runs. */
export interface CalendarDeltaCursor {
  readonly mailbox_id: string;
  readonly delta_link_by_calendar: Readonly<Record<string, string>>;
  readonly updated_at: string;
  /**
   * The head snapshot when the cursor was saved. The links are resumed only while it is still the
   * newest readable manifest (issue #704). Absent on cursors written before 7.0.
   */
  readonly snapshot_id?: string;
}
