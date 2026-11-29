import type { GraphEventPayload } from '@/ports/calendar/connector.port';

/** A captured file attachment of a stored event, without its bytes. */
export interface CalendarStoredAttachmentInfo {
  readonly attachment_id: string;
  readonly name: string;
  readonly content_type?: string | undefined;
  readonly is_inline: boolean;
  /** The `cid:` name the event body uses for an inline image. */
  readonly content_id?: string | undefined;
  readonly size_bytes: number;
}

/** One event as a snapshot stored it, read from storage only. */
export interface CalendarStoredEvent {
  readonly snapshot_id: string;
  readonly event_id: string;
  readonly calendar_id: string;
  readonly calendar_name?: string | undefined;
  /** Graph `type`: `singleInstance` or `seriesMaster`. */
  readonly event_type: string;
  /**
   * The event exactly as Microsoft Graph returned it. A series master carries its
   * `exceptionOccurrences` and `cancelledOccurrences`. Its keys are never converted.
   */
  readonly event: GraphEventPayload;
  /** The file attachments the backup captured, each readable with `read_event_attachment`. */
  readonly attachments: readonly CalendarStoredAttachmentInfo[];
}

/** One captured file attachment, with its bytes. */
export interface CalendarStoredAttachment extends CalendarStoredAttachmentInfo {
  readonly snapshot_id: string;
  readonly event_id: string;
  readonly content: Buffer;
}
