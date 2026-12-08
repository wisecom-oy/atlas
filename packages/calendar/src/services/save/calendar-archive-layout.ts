import { readable_archive_name } from '@wisecom/atlas-core/services/shared/save-archive/archive-entry-name';
import type { ItemSaveVisit } from '@wisecom/atlas-core/services/shared/save-archive/item-save-archive';
import type {
  CalendarAttachmentRecord,
  CalendarEventEntry,
  CalendarRecord,
  CalendarSnapshotManifest,
} from '@wisecom/atlas-types';

/** Version of the `calendar.json` layout, raised when a reader would have to change. */
export const CALENDAR_SAVE_FORMAT_VERSION = 1;

/** An attachment written to the archive, and where. */
export interface SavedAttachment {
  readonly record: CalendarAttachmentRecord;
  readonly path: string;
}

/** The archive files one event was written to. */
export interface SavedEvent {
  readonly entry: CalendarEventEntry;
  readonly json: string;
  readonly attachments: readonly SavedAttachment[];
  /** What the event's `.ics` components could not hold. */
  readonly not_expressed: readonly string[];
}

/** A stored object the archive lacks: the event itself, or one of its attachments. */
export interface LeftOutCalendarObject {
  readonly entry: CalendarEventEntry;
  readonly object: 'event' | 'attachment';
  readonly attachment?: CalendarAttachmentRecord | undefined;
  readonly reason: string;
}

/** The archive folder of one calendar: `calendars/<name>-<digest>`. */
export function calendar_directory(
  calendar: CalendarRecord | undefined,
  calendar_id: string,
): string {
  return `calendars/${readable_archive_name(calendar?.display_name, calendar_id, 'Calendar')}`;
}

/** The name, without extension, an event's files share. */
export function event_base_name(entry: CalendarEventEntry): string {
  return readable_archive_name(entry.subject, entry.event_id, 'event');
}

/**
 * An attachment's file name: its own name made safe, a digest of its ID, and its extension, so two
 * attachments called `agenda.pdf` on one event both survive.
 */
export function attachment_file_name(record: CalendarAttachmentRecord): string {
  const dot = record.name.lastIndexOf('.');
  const extension = dot > 0 ? record.name.slice(dot + 1) : '';
  const stem = dot > 0 ? record.name.slice(0, dot) : record.name;
  const safe_extension = /^[A-Za-z0-9]{1,10}$/.test(extension) ? `.${extension}` : '';
  return `${readable_archive_name(stem, record.attachment_id, 'attachment')}${safe_extension}`;
}

/** What a run wrote and what it could not, for the archive's `calendar.json`. */
export interface CalendarIndexContent {
  readonly manifest: CalendarSnapshotManifest;
  readonly directories: ReadonlyMap<string, string>;
  readonly saved: readonly SavedEvent[];
  readonly left_out: readonly LeftOutCalendarObject[];
  readonly visit: ItemSaveVisit;
}

/**
 * Top-level `calendar.json`: the snapshot, its calendars, every event written with its files, and
 * what the archive lacks. `complete` is false when anything was left out or the run stopped early,
 * so a partial archive cannot be mistaken for a whole one.
 */
export function calendar_index_document(content: CalendarIndexContent): string {
  const { manifest, directories, saved, left_out, visit } = content;
  const document = {
    save_format_version: CALENDAR_SAVE_FORMAT_VERSION,
    snapshot_id: manifest.snapshot_id,
    mailbox_id: manifest.mailbox_id,
    snapshot_created_at: manifest.created_at,
    complete: !visit.interrupted && left_out.length === 0,
    interrupted: visit.interrupted,
    events_in_snapshot: manifest.entries.length,
    events_not_reached: manifest.entries.length - visit.processed,
    calendars: manifest.calendars.map((calendar) => ({
      calendar_id: calendar.calendar_id,
      display_name: calendar.display_name,
      is_default: calendar.is_default,
      archive_folder: directories.get(calendar.calendar_id),
    })),
    events: saved.map(({ entry, json, attachments, not_expressed }) => ({
      event_id: entry.event_id,
      calendar_id: entry.calendar_id,
      event_type: entry.event_type,
      subject: entry.subject,
      start_at: entry.start_at,
      json,
      attachments: attachments.map(({ record, path }) => ({
        attachment_id: record.attachment_id,
        name: record.name,
        content_type: record.content_type,
        is_inline: record.is_inline,
        path,
      })),
      not_expressed_in_ics: not_expressed,
    })),
    left_out: left_out.map(({ entry, object, attachment, reason }) => ({
      event_id: entry.event_id,
      calendar_id: entry.calendar_id,
      subject: entry.subject,
      object,
      attachment_id: attachment?.attachment_id,
      attachment_name: attachment?.name,
      reason,
    })),
  };
  return JSON.stringify(document, null, 2);
}
