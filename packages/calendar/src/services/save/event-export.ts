import type { ArchiveEntrySink } from '@wisecom/atlas-core/services/shared/save-archive/item-save-archive';
import { append_all } from '@wisecom/atlas-core/utils/append-all';
import { read_verified_content } from '@wisecom/atlas-core/services/shared/stored-objects/verified-content-read';
import {
  UnreadableContentError,
  type CalendarEventEntry,
  type TenantContext,
} from '@wisecom/atlas-types';
import {
  attachment_file_name,
  event_base_name,
  type LeftOutCalendarObject,
  type SavedAttachment,
  type SavedEvent,
} from '@/services/save/calendar-archive-layout';
import type { CalendarFileContent } from '@/services/save/ical-calendar';
import { build_event_components } from '@/services/save/ical-event';
import { error_message } from '@/services/shared/error-message';
import { is_record } from '@/services/shared/json-record';

/** What the run has written so far and what it had to leave out. */
export interface CalendarExportTally {
  readonly saved: SavedEvent[];
  readonly left_out: LeftOutCalendarObject[];
  attachments_saved: number;
}

/** A tally with nothing saved and nothing left out. */
export function empty_calendar_tally(): CalendarExportTally {
  return { saved: [], left_out: [], attachments_saved: 0 };
}

/** Where one event is written: its calendar's folder and `.ics` collector, and the run's tally. */
export interface EventExportContext {
  readonly ctx: TenantContext;
  readonly directory: string;
  readonly file: CalendarFileContent;
  readonly tally: CalendarExportTally;
  readonly write: ArchiveEntrySink;
  /** The `DTSTAMP` every component carries: when the snapshot was taken. */
  readonly dtstamp_ms: number;
}

/** Names an event in a report line. */
export function event_label(entry: CalendarEventEntry): string {
  return `event "${entry.subject ?? entry.event_id}"`;
}

/**
 * Writes one event: its stored JSON, each captured attachment as a file, and its components into
 * the calendar's `.ics`. An event whose own object cannot be read is left out and recorded; an
 * attachment that cannot be read is recorded and the event is still written. Any other error
 * propagates.
 */
export async function export_event(
  context: EventExportContext,
  entry: CalendarEventEntry,
): Promise<void> {
  const { ctx, directory, file, tally, write } = context;
  let event: Readonly<Record<string, unknown>>;
  try {
    event = await read_event_json(ctx, entry);
  } catch (err) {
    if (!(err instanceof UnreadableContentError)) throw err;
    tally.left_out.push({ entry, object: 'event', reason: error_message(err) });
    return;
  }
  const base = event_base_name(entry);
  const json = `${directory}/events/${base}.json`;
  await write(json, Buffer.from(JSON.stringify(event, null, 2), 'utf8'));
  const attachments = await export_attachments(context, entry, `${directory}/attachments/${base}`);
  const components = build_event_components(event, entry.event_id, context.dtstamp_ms);
  append_all(file.components, components.lines);
  for (const zone of components.zones) file.zones.add(zone);
  tally.saved.push({ entry, json, attachments, not_expressed: components.problems });
}

async function read_event_json(
  ctx: TenantContext,
  entry: CalendarEventEntry,
): Promise<Readonly<Record<string, unknown>>> {
  const bytes = await read_verified_content(ctx, entry.storage_key, entry.checksum);
  let parsed: unknown;
  try {
    parsed = JSON.parse(bytes.toString('utf8'));
  } catch (err) {
    throw new UnreadableContentError('stored event is not valid JSON', { cause: err });
  }
  if (!is_record(parsed)) throw new UnreadableContentError('stored event is not a JSON object');
  return parsed;
}

async function export_attachments(
  context: EventExportContext,
  entry: CalendarEventEntry,
  folder: string,
): Promise<SavedAttachment[]> {
  const { ctx, tally, write } = context;
  const saved: SavedAttachment[] = [];
  for (const record of entry.attachments ?? []) {
    let bytes: Buffer;
    try {
      bytes = await read_verified_content(ctx, record.storage_key, record.checksum);
    } catch (err) {
      if (!(err instanceof UnreadableContentError)) throw err;
      tally.left_out.push({
        entry,
        object: 'attachment',
        attachment: record,
        reason: error_message(err),
      });
      continue;
    }
    const path = `${folder}/${attachment_file_name(record)}`;
    await write(path, bytes);
    tally.attachments_saved++;
    saved.push({ record, path });
  }
  return saved;
}
