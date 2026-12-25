import type { Client } from '@microsoft/microsoft-graph-client';
import { GRAPH_CLIENT_TOKEN, probe_graph_read } from '@wisecom/atlas-m365-graph';
import type {
  CalendarConnector,
  CalendarEventDelta,
  DeltaPageLimit,
  EventAttachmentUpload,
  GraphCalendar,
  GraphEventAttachment,
  GraphEventPayload,
  MailboxRef,
} from '@wisecom/atlas-types';
import { inject, injectable } from 'inversify';
import {
  fetch_attachment_content,
  list_event_attachments,
  upload_event_attachment,
} from '@/adapters/graph-calendar-attachments';
import {
  create_calendar,
  find_calendar,
  list_calendars,
} from '@/adapters/graph-calendar-calendars';
import { mailbox_url } from '@/adapters/graph-calendar-requests';
import { fetch_calendar_delta } from '@/adapters/graph-calendar-delta';
import {
  create_event,
  delete_event,
  fetch_series_master,
  list_calendar_events,
  list_series_instances,
  update_event,
} from '@/adapters/graph-calendar-events';

/** Microsoft Graph implementation of the calendar connector. */
@injectable()
export class GraphCalendarConnector implements CalendarConnector {
  constructor(@inject(GRAPH_CLIENT_TOKEN) private readonly _client: Client) {}

  /** Reads the default calendar's id, which needs the same permission as every event read. */
  async probe_availability(mailbox: MailboxRef): Promise<void> {
    await probe_graph_read(this._client, `${mailbox_url(mailbox.mailbox_id)}/calendar?$select=id`);
  }

  /** Lists the mailbox's calendars, default calendar first. */
  async list_calendars(mailbox: MailboxRef): Promise<GraphCalendar[]> {
    return list_calendars(this._client, mailbox.mailbox_id);
  }

  /** Reads one calendar by id; undefined when Graph confirmed it gone with a 404 on every read. */
  async find_calendar(
    mailbox: MailboxRef,
    calendar_id: string,
  ): Promise<GraphCalendar | undefined> {
    return find_calendar(this._client, mailbox.mailbox_id, calendar_id);
  }

  /** Reads one calendar's event changes since `delta_link`, or the full calendar when absent. */
  async fetch_event_delta(
    mailbox: MailboxRef,
    calendar_id: string,
    delta_link?: string,
    limit?: DeltaPageLimit,
  ): Promise<CalendarEventDelta> {
    return fetch_calendar_delta(this._client, mailbox.mailbox_id, calendar_id, delta_link, limit);
  }

  /** Reads a series master with its exceptions and cancellations, in `time_zone`. */
  async fetch_series_master(
    mailbox: MailboxRef,
    event_id: string,
    time_zone: string,
  ): Promise<GraphEventPayload> {
    return fetch_series_master(this._client, mailbox.mailbox_id, event_id, time_zone);
  }

  /** Lists an event's attachments without their content. */
  async list_event_attachments(
    mailbox: MailboxRef,
    event_id: string,
  ): Promise<GraphEventAttachment[]> {
    return list_event_attachments(this._client, mailbox.mailbox_id, event_id);
  }

  /** Returns one file attachment's bytes. */
  async fetch_attachment_content(
    mailbox: MailboxRef,
    event_id: string,
    attachment_id: string,
  ): Promise<Uint8Array> {
    return fetch_attachment_content(this._client, mailbox.mailbox_id, event_id, attachment_id);
  }

  /** Lists a calendar's events with the fields restore matches on. */
  async list_calendar_events(
    mailbox: MailboxRef,
    calendar_id: string,
  ): Promise<GraphEventPayload[]> {
    return list_calendar_events(this._client, mailbox.mailbox_id, calendar_id);
  }

  /** Creates a calendar. */
  async create_calendar(mailbox: MailboxRef, name: string): Promise<GraphCalendar> {
    return create_calendar(this._client, mailbox.mailbox_id, name);
  }

  /** Creates an event and returns its id. */
  async create_event(
    mailbox: MailboxRef,
    calendar_id: string,
    payload: Readonly<Record<string, unknown>>,
  ): Promise<string> {
    return create_event(this._client, mailbox.mailbox_id, calendar_id, payload);
  }

  /** Lists a series' occurrences and exceptions in a window. */
  async list_series_instances(
    mailbox: MailboxRef,
    series_master_id: string,
    window: { readonly start: string; readonly end: string; readonly time_zone: string },
  ): Promise<GraphEventPayload[]> {
    return list_series_instances(this._client, mailbox.mailbox_id, series_master_id, window);
  }

  /** Applies a partial update to an event or occurrence. */
  async update_event(
    mailbox: MailboxRef,
    event_id: string,
    patch: Readonly<Record<string, unknown>>,
  ): Promise<void> {
    return update_event(this._client, mailbox.mailbox_id, event_id, patch);
  }

  /** Removes one occurrence of a series this restore created. */
  async delete_occurrence(mailbox: MailboxRef, occurrence_id: string): Promise<void> {
    return delete_event(this._client, mailbox.mailbox_id, occurrence_id);
  }

  /** Deletes an event or whole series an earlier restore created but never completed. */
  async delete_event(mailbox: MailboxRef, event_id: string): Promise<void> {
    return delete_event(this._client, mailbox.mailbox_id, event_id);
  }

  /** Adds a file attachment to an event. */
  async upload_event_attachment(
    mailbox: MailboxRef,
    event_id: string,
    attachment: EventAttachmentUpload,
  ): Promise<void> {
    return upload_event_attachment(this._client, mailbox.mailbox_id, event_id, attachment);
  }
}
