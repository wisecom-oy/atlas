import { compute_content_digests } from '@wisecom/atlas-core/services/shared/stored-objects/content-digests';
import { append_all } from '@wisecom/atlas-core/utils/append-all';
import type {
  CalendarAttachmentRecord,
  CalendarConnector,
  CalendarEventEntry,
  GraphEventPayload,
  TenantContext,
} from '@wisecom/atlas-types';
import {
  body_inline_references,
  needs_attachment_listing,
  unresolved_inline_references,
} from '@/services/backup/calendar-inline-references';
import { event_schedule_fields } from '@/services/backup/event-schedule-fields';
import { put_content_if_absent } from '@/services/shared/content-objects';
import { is_record } from '@/services/shared/json-record';
import { calendar_attachment_key, calendar_data_key } from '@/services/shared/storage-keys';
import { full_snapshot_owner_ref } from '@wisecom/atlas-core/services/shared/full-snapshot/full-snapshot-mailbox-ref';

/** Shared inputs for storing the events of one mailbox. */
export interface EventStoreDeps {
  readonly ctx: TenantContext;
  readonly connector: CalendarConnector;
  readonly tenant_id: string;
  readonly mailbox_id: string;
}

/** Objects an event contributed, the manifest entry that points at them, and what was left out. */
export interface StoredEvent {
  readonly entry: CalendarEventEntry;
  readonly objects_stored: number;
  /** Attachments left out: item and reference attachments, and one per exception carrying attachments. */
  readonly attachments_skipped: number;
  readonly warnings: readonly string[];
}

/**
 * The zone a series is defined in. Its occurrences keep their wall-clock time across daylight
 * saving changes only when the master is restored in this zone rather than in UTC.
 */
export function series_time_zone(event: GraphEventPayload): string {
  const recurrence = event['recurrence'];
  if (is_record(recurrence) && is_record(recurrence['range'])) {
    const zone = recurrence['range']['recurrenceTimeZone'];
    if (typeof zone === 'string' && zone !== '') return zone;
  }
  const original = event['originalStartTimeZone'];
  return typeof original === 'string' && original !== '' ? original : 'UTC';
}

/** Graph's error code for a `Prefer: outlook.timezone` value Exchange cannot use (HTTP 400). */
const TIME_ZONE_NOT_SUPPORTED = 'TimeZoneNotSupportedException';

/** Whether Graph rejected the requested output time zone, judged by its error code alone. */
function is_time_zone_rejected(err: unknown): boolean {
  return (
    typeof err === 'object' && err !== null && 'code' in err && err.code === TIME_ZONE_NOT_SUPPORTED
  );
}

/**
 * The payload to store. A series master is re-read with its exceptions and cancellations in its
 * own zone; a zone Exchange rejects (for example a custom zone) falls back to UTC. Any other
 * error, including other 400s, fails the event with Graph's own message.
 */
async function payload_to_store(
  deps: EventStoreDeps,
  event: GraphEventPayload,
): Promise<GraphEventPayload> {
  if (event['type'] !== 'seriesMaster') return event;
  const { connector } = deps;
  const zone = series_time_zone(event);
  try {
    return await connector.fetch_series_master(full_snapshot_owner_ref(deps), event.id, zone);
  } catch (err) {
    if (zone === 'UTC' || !is_time_zone_rejected(err)) throw err;
    return connector.fetch_series_master(full_snapshot_owner_ref(deps), event.id, 'UTC');
  }
}

function string_or_undefined(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

/** Warning for a `cid:` image the body references that the listing does not return. */
const UNRESOLVED_INLINE_WARNING = 'inline image referenced by the body is not captured';

interface StoredAttachments {
  readonly records: CalendarAttachmentRecord[];
  readonly objects_stored: number;
  /** One per attachment that is not a file and was therefore not stored. */
  readonly warnings: string[];
}

/**
 * Stores the event's file attachments. Other attachment kinds get one warning each, not stored.
 * A `cid:` image the body references with no listed attachment behind it gets one warning too.
 */
async function store_attachments(
  deps: EventStoreDeps,
  event_id: string,
  references: readonly string[],
): Promise<StoredAttachments> {
  const { ctx, connector, mailbox_id } = deps;
  const listed = await connector.list_event_attachments(full_snapshot_owner_ref(deps), event_id);
  const records: CalendarAttachmentRecord[] = [];
  const warnings: string[] = [];
  let objects_stored = 0;
  for (const attachment of listed) {
    if (attachment.kind !== 'file') {
      warnings.push(`${attachment.kind} attachment "${attachment.name}" is not captured`);
      continue;
    }
    const bytes = Buffer.from(
      await connector.fetch_attachment_content(
        full_snapshot_owner_ref(deps),
        event_id,
        attachment.id,
      ),
    );
    const digests = compute_content_digests(ctx, bytes);
    const storage_key = calendar_attachment_key(mailbox_id, digests.content_name);
    if (await put_content_if_absent(ctx, storage_key, bytes)) objects_stored += 1;
    records.push({
      attachment_id: attachment.id,
      name: attachment.name,
      content_type: attachment.content_type,
      is_inline: attachment.is_inline,
      content_id: attachment.content_id,
      storage_key,
      checksum: digests.checksum,
      size_bytes: bytes.length,
    });
  }
  const unresolved = unresolved_inline_references(references, listed);
  append_all(
    warnings,
    unresolved.map(() => UNRESOLVED_INLINE_WARNING),
  );
  return { records, objects_stored, warnings };
}

/** Stores an event's JSON and its file attachments under keyed content names. */
export async function store_event_entry(
  deps: EventStoreDeps,
  calendar_id: string,
  event: GraphEventPayload,
): Promise<StoredEvent> {
  const payload = await payload_to_store(deps, event);
  const data = Buffer.from(JSON.stringify(payload));
  const digests = compute_content_digests(deps.ctx, data);
  const storage_key = calendar_data_key(deps.mailbox_id, digests.content_name);
  let objects_stored = (await put_content_if_absent(deps.ctx, storage_key, data)) ? 1 : 0;
  const references = body_inline_references(payload);
  const attachments = needs_attachment_listing(payload, references)
    ? await store_attachments(deps, event.id, references)
    : { records: [], objects_stored: 0, warnings: [] };
  objects_stored += attachments.objects_stored;
  const entry: CalendarEventEntry = {
    event_id: event.id,
    calendar_id,
    event_type: string_or_undefined(payload['type']) ?? 'singleInstance',
    subject: string_or_undefined(payload['subject']),
    ...event_schedule_fields(event),
    last_modified_at: string_or_undefined(payload['lastModifiedDateTime']),
    storage_key,
    checksum: digests.checksum,
    size_bytes: data.length,
    ...(attachments.records.length > 0 ? { attachments: attachments.records } : {}),
  };
  const exceptions_with_files = count_exceptions_with_attachments(payload);
  const warnings =
    exceptions_with_files > 0
      ? [
          ...attachments.warnings,
          `attachments on ${exceptions_with_files} recurrence exception(s) are not captured`,
        ]
      : attachments.warnings;
  const attachments_skipped = attachments.warnings.length + exceptions_with_files;
  return { entry, objects_stored, attachments_skipped, warnings };
}

/**
 * Counts the series' exception occurrences that carry attachments. Those attachments are not
 * stored; Graph reports only the flag here, so each exception counts once.
 */
function count_exceptions_with_attachments(payload: GraphEventPayload): number {
  const exceptions = payload['exceptionOccurrences'];
  if (!Array.isArray(exceptions)) return 0;
  return exceptions.filter((x) => is_record(x) && x['hasAttachments'] === true).length;
}
