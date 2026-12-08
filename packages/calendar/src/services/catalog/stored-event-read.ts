import {
  read_stored_item,
  read_stored_json_object,
} from '@wisecom/atlas-core/services/shared/stored-objects/stored-item-read';
import {
  NotFoundError,
  type CalendarAttachmentRecord,
  type CalendarEventEntry,
  type CalendarSnapshotManifest,
  type CalendarStoredAttachment,
  type CalendarStoredAttachmentInfo,
  type CalendarStoredEvent,
  type GraphEventPayload,
  type TenantContext,
} from '@wisecom/atlas-types';

/** The snapshot's entry for an event, or `NotFoundError` when the snapshot does not hold it. */
export function find_event_entry(
  manifest: CalendarSnapshotManifest,
  event_id: string,
): CalendarEventEntry {
  const entry = manifest.entries.find((candidate) => candidate.event_id === event_id);
  if (entry === undefined) {
    throw new NotFoundError(
      `Event ${event_id} not found in calendar snapshot ${manifest.snapshot_id}`,
    );
  }
  return entry;
}

/** An attachment as a caller sees it: everything but where and how it is stored. */
function attachment_info(record: CalendarAttachmentRecord): CalendarStoredAttachmentInfo {
  return {
    attachment_id: record.attachment_id,
    name: record.name,
    content_type: record.content_type,
    is_inline: record.is_inline,
    content_id: record.content_id,
    size_bytes: record.size_bytes,
  };
}

/** Reads one event's stored JSON and lists the attachments captured with it. */
export async function read_stored_event(
  ctx: TenantContext,
  manifest: CalendarSnapshotManifest,
  entry: CalendarEventEntry,
): Promise<CalendarStoredEvent> {
  const event = await read_stored_json_object(ctx, entry.storage_key, entry.checksum);
  const calendar = manifest.calendars.find(
    (candidate) => candidate.calendar_id === entry.calendar_id,
  );
  return {
    snapshot_id: manifest.snapshot_id,
    event_id: entry.event_id,
    calendar_id: entry.calendar_id,
    calendar_name: calendar?.display_name,
    event_type: entry.event_type,
    event: event as GraphEventPayload,
    attachments: (entry.attachments ?? []).map(attachment_info),
  };
}

/** Reads one captured attachment, or `NotFoundError` when the event does not carry it. */
export async function read_stored_attachment(
  ctx: TenantContext,
  manifest: CalendarSnapshotManifest,
  entry: CalendarEventEntry,
  attachment_id: string,
): Promise<CalendarStoredAttachment> {
  const record = (entry.attachments ?? []).find(
    (candidate) => candidate.attachment_id === attachment_id,
  );
  if (record === undefined) {
    throw new NotFoundError(
      `Attachment ${attachment_id} of event ${entry.event_id} not found in calendar snapshot ${manifest.snapshot_id}`,
    );
  }
  const content = await read_stored_item(ctx, record.storage_key, record.checksum);
  return {
    ...attachment_info(record),
    snapshot_id: manifest.snapshot_id,
    event_id: entry.event_id,
    content,
  };
}
