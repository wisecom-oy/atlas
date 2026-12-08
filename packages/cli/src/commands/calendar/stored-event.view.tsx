import { Box, Text } from 'ink';
import type { ReactElement } from 'react';
import type {
  CalendarEventEntry,
  CalendarSnapshotManifest,
  CalendarStoredAttachmentInfo,
  CalendarStoredEvent,
} from '@wisecom/atlas-types';
import { format_bytes } from '@/command-formatters';
import {
  format_email_address,
  format_item_body,
  format_recipients,
  read_record,
  read_string,
} from '@/commands/shared/graph-field-format';
import type { SnapshotEntryLine } from '@/commands/shared/snapshot-entry-lines';
import { KeyValueList, type KeyValueItem } from '@/ui/components/key-value-list';
import { render_static_view } from '@/ui/render';

const EVENT_TYPE_LABELS: Readonly<Record<string, string>> = {
  singleInstance: 'single',
  seriesMaster: 'series',
};

/** `single` or `series` for the Graph event type, or the type itself when it is another. */
function event_type_label(event_type: string): string {
  return EVENT_TYPE_LABELS[event_type] ?? event_type;
}

/**
 * The listing line of one event: its ID, then start and type, and with `reveal_labels` its
 * calendar and subject. Calendar names are chosen by the user and can be as personal as a
 * subject, so `-S` reveals both or neither.
 */
export function event_entry_line(
  entry: CalendarEventEntry,
  manifest: CalendarSnapshotManifest,
  reveal_labels: boolean,
): SnapshotEntryLine {
  const start = format_entry_start(entry);
  const type = event_type_label(entry.event_type);
  if (!reveal_labels) return { id: entry.event_id, fields: [start, type, 'HIDDEN'] };
  const calendar = manifest.calendars.find((c) => c.calendar_id === entry.calendar_id);
  return {
    id: entry.event_id,
    fields: [
      start,
      calendar?.display_name ?? entry.calendar_id,
      type,
      entry.subject ?? '(no subject)',
    ],
  };
}

/**
 * When an entry starts, from the UTC `start_at` the manifest records: a date for an all-day event,
 * a minute in UTC otherwise, and `-` for an entry written before Atlas recorded it.
 */
function format_entry_start(entry: CalendarEventEntry): string {
  if (entry.start_at === undefined) return '-';
  if (entry.is_all_day === true) return `${entry.start_at.slice(0, 10)} all day`;
  return `${entry.start_at.slice(0, 16).replace('T', ' ')} UTC`;
}

/** Prints one stored event: its fields, its body as text, and its captured attachments. */
export async function print_stored_event(stored: CalendarStoredEvent): Promise<void> {
  await render_static_view(
    <Box flexDirection="column">
      <KeyValueList items={event_detail_items(stored)} />
      <Text dimColor>{'-'.repeat(60)}</Text>
      <Text>{format_item_body(stored.event['body'])}</Text>
      <AttachmentList attachments={stored.attachments} />
    </Box>,
  );
}

/** The labelled fields of a stored event; a field the event does not carry is left out. */
function event_detail_items(stored: CalendarStoredEvent): KeyValueItem[] {
  const { event } = stored;
  const items: KeyValueItem[] = [
    { label: 'Subject', value: read_string(event['subject']) || '(no subject)' },
    { label: 'Calendar', value: stored.calendar_name ?? stored.calendar_id },
    { label: 'Type', value: event_type_label(stored.event_type) },
    { label: 'Start', value: format_event_time(event['start']) },
    { label: 'End', value: format_event_time(event['end']) },
  ];
  const optional: [string, string][] = [
    ['All day', event['isAllDay'] === true ? 'yes' : ''],
    ['Location', read_string(read_record(event['location'])?.['displayName'])],
    ['Organizer', format_email_address(read_record(event['organizer'])?.['emailAddress'])],
    ['Attendees', format_recipients(event['attendees'])],
    ['Recurrence', format_recurrence(event)],
  ];
  for (const [label, value] of optional) {
    if (value) items.push({ label, value });
  }
  return items;
}

/** Formats a Graph `dateTimeTimeZone` as `dateTime (timeZone)`. */
function format_event_time(value: unknown): string {
  const time = read_record(value);
  const date_time = read_string(time?.['dateTime']);
  if (!date_time) return '-';
  const time_zone = read_string(time?.['timeZone']);
  return time_zone ? `${date_time} (${time_zone})` : date_time;
}

/** Summarises a series master's pattern, range, and changed or cancelled occurrences. */
function format_recurrence(event: CalendarStoredEvent['event']): string {
  const recurrence = read_record(event['recurrence']);
  if (!recurrence) return '';
  const pattern = read_record(recurrence['pattern']);
  const range = read_record(recurrence['range']);
  const interval = typeof pattern?.['interval'] === 'number' ? pattern['interval'] : 1;
  const start = read_string(range?.['startDate']);
  const end = read_string(range?.['endDate']);
  const parts = [`${read_string(pattern?.['type']) || 'unknown'}, interval ${interval}`];
  if (start)
    parts.push(
      end && read_string(range?.['type']) === 'endDate' ? `${start} to ${end}` : `from ${start}`,
    );
  const changed = count_items(event['exceptionOccurrences']);
  const cancelled = count_items(event['cancelledOccurrences']);
  if (changed > 0) parts.push(`${changed} changed occurrence(s)`);
  if (cancelled > 0) parts.push(`${cancelled} cancelled occurrence(s)`);
  return parts.join(', ');
}

function count_items(value: unknown): number {
  return Array.isArray(value) ? value.length : 0;
}

/** Lists the captured file attachments of an event: name, MIME type, size, and whether inline. */
function AttachmentList({
  attachments,
}: {
  attachments: readonly CalendarStoredAttachmentInfo[];
}): ReactElement | null {
  if (attachments.length === 0) return null;
  return (
    <Box flexDirection="column">
      <Text dimColor>{'-'.repeat(60)}</Text>
      <Text bold>{`Attachments (${attachments.length}):`}</Text>
      {attachments.map((a, i) => (
        <Text key={a.attachment_id}>
          {`  ${i + 1}. ${a.name}  `}
          <Text dimColor>{a.content_type ?? 'unknown type'}</Text>
          {`  ${format_bytes(a.size_bytes)}`}
          {a.is_inline ? <Text dimColor>{'  (inline)'}</Text> : undefined}
        </Text>
      ))}
    </Box>
  );
}
