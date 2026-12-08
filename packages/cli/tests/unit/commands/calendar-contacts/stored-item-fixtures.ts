import { vi } from 'vitest';
import { Command } from 'commander';
import { Container } from 'inversify';
import 'reflect-metadata';
import { ATLAS_CONFIG_TOKEN } from '@wisecom/atlas-core';
import {
  CALENDAR_CATALOG_USE_CASE_TOKEN,
  CALENDAR_RESTORE_USE_CASE_TOKEN,
  CONTACTS_CATALOG_USE_CASE_TOKEN,
  CONTACTS_RESTORE_USE_CASE_TOKEN,
  USER_IDENTITY_RESOLVER_TOKEN,
  type CalendarSnapshotManifest,
  type CalendarStoredEvent,
  type ContactsSnapshotManifest,
  type ContactsStoredContact,
} from '@wisecom/atlas-types';
import { register_calendar_command } from '@/commands/calendar/calendar.command';
import { register_contacts_command } from '@/commands/contacts/contacts.command';

/** Fixtures for `list -s` and `read` on Calendar and Contacts (issue #1054). All values are fake. */

export const TENANT = 'tenant-1';
export const OWNER = 'owner-1';
export const MAILBOX = 'user@example.com';

/** A Graph item ID is longer than an 80-column terminal, so a table would cut it. */
export function long_id(prefix: string, index: number): string {
  return `${prefix}${String(index).padStart(4, '0')}-${'x'.repeat(150)}=`;
}

function calendar_manifest(count: number): CalendarSnapshotManifest {
  return {
    id: 'm-1',
    tenant_id: TENANT,
    mailbox_id: OWNER,
    snapshot_id: 'cal-snap-1-abc',
    created_at: '2026-05-01T08:00:00.000Z',
    total_events: count,
    total_size_bytes: 2048,
    calendars: [{ calendar_id: 'cal-1', display_name: 'Board meetings', is_default: true }],
    entries: Array.from({ length: count }, (_, i) => ({
      event_id: long_id('AAMkEVENT', i),
      calendar_id: 'cal-1',
      event_type: i === 0 ? 'seriesMaster' : 'singleInstance',
      subject: `Planning ${i}`,
      start_at: '2026-12-10T08:00:00.0000000',
      storage_key: `calendar/data/${i}`,
      checksum: 'c',
      size_bytes: 10,
    })),
  };
}

function contacts_manifest(count: number): ContactsSnapshotManifest {
  return {
    id: 'm-1',
    tenant_id: TENANT,
    mailbox_id: OWNER,
    snapshot_id: 'ct-snap-1-abc',
    created_at: '2026-05-01T08:00:00.000Z',
    total_contacts: count,
    total_size_bytes: 2048,
    folders: [
      { folder_id: 'f-default', display_name: 'Contacts', path: [] },
      { folder_id: 'f-team', display_name: 'Team', path: ['Team'] },
    ],
    entries: Array.from({ length: count }, (_, i) => ({
      contact_id: long_id('AAMkCONTACT', i),
      folder_id: i === 0 ? 'f-team' : 'f-default',
      display_name: `Contact ${i}`,
      storage_key: `contacts/data/${i}`,
      checksum: 'c',
      size_bytes: 10,
      ...(i === 0 ? { photo_storage_key: 'contacts/photo/0' } : {}),
    })),
  };
}

const STORED_EVENT: CalendarStoredEvent = {
  snapshot_id: 'cal-snap-1-abc',
  event_id: 'event-1',
  calendar_id: 'cal-1',
  calendar_name: 'Calendar',
  event_type: 'singleInstance',
  event: {
    id: 'event-1',
    subject: 'Quarterly review',
    start: { dateTime: '2026-12-10T08:00:00.0000000', timeZone: 'UTC' },
    end: { dateTime: '2026-12-10T09:00:00.0000000', timeZone: 'UTC' },
    location: { displayName: 'Room 1' },
    organizer: { emailAddress: { name: 'Organizer Name', address: 'organizer@example.com' } },
    attendees: [{ emailAddress: { name: 'Attendee Name', address: 'attendee@example.com' } }],
    body: { contentType: 'html', content: '<p>Agenda attached.</p>' },
  },
  attachments: [
    {
      attachment_id: 'att-1',
      name: 'agenda.pdf',
      content_type: 'application/pdf',
      is_inline: false,
      size_bytes: 2048,
    },
  ],
};

const STORED_CONTACT: ContactsStoredContact = {
  snapshot_id: 'ct-snap-1-abc',
  contact_id: 'contact-1',
  folder_id: 'f-team',
  folder_path: ['Team'],
  display_name: 'Example Contact',
  has_photo: true,
  contact: {
    id: 'contact-1',
    displayName: 'Example Contact',
    companyName: 'Contoso',
    emailAddresses: [{ name: 'Example Contact', address: 'contact@example.com' }],
    mobilePhone: '+1 555 0100',
    personalNotes: 'Met at the conference.',
  },
};

/** Everything a test needs to drive one workload's `list -s`, `read`, and `restore`. */
export const STORED_ITEM_WORKLOADS = [
  {
    name: 'calendar',
    register: register_calendar_command,
    catalog_token: CALENDAR_CATALOG_USE_CASE_TOKEN,
    restore_token: CALENDAR_RESTORE_USE_CASE_TOKEN,
    snapshot_method: 'get_calendar_snapshot',
    summaries_method: 'list_calendar_snapshot_summaries',
    read_method: 'read_event',
    restore_method: 'restore_calendar',
    restore_option: 'event_ids',
    item_flag: '--event',
    reveal_flag: '-S',
    snapshot: 'cal-snap-1-abc',
    manifest: calendar_manifest,
    label: (i: number) => `Planning ${i}`,
    container_label: 'Board meetings',
    stored: STORED_EVENT,
    read_id: 'event-1',
    read_view: [
      'Quarterly review',
      'Room 1',
      'Organizer Name <organizer@example.com>',
      'Agenda attached.',
      'agenda.pdf',
    ],
  },
  {
    name: 'contacts',
    register: register_contacts_command,
    catalog_token: CONTACTS_CATALOG_USE_CASE_TOKEN,
    restore_token: CONTACTS_RESTORE_USE_CASE_TOKEN,
    snapshot_method: 'get_contacts_snapshot',
    summaries_method: 'list_contacts_snapshot_summaries',
    read_method: 'read_contact',
    restore_method: 'restore_contacts',
    restore_option: 'contact_ids',
    item_flag: '--contact',
    reveal_flag: '-N',
    snapshot: 'ct-snap-1-abc',
    manifest: contacts_manifest,
    label: (i: number) => `Contact ${i}`,
    container_label: 'Team',
    stored: STORED_CONTACT,
    read_id: 'contact-1',
    read_view: [
      'Example Contact',
      'Team',
      'Contoso',
      'contact@example.com',
      'Met at the conference.',
    ],
  },
] as const;

export type StoredItemWorkload = (typeof STORED_ITEM_WORKLOADS)[number];

/** The use-case methods a test drives, keyed by name, each a mock. */
export type PortMethods = Record<string, ReturnType<typeof vi.fn>>;

/** Parses `argv` through the workload's command group over a container holding the given ports. */
export function run_command(
  workload: StoredItemWorkload,
  ports: { catalog?: PortMethods; restore?: PortMethods },
  argv: string[],
): Promise<Command> {
  const container = new Container();
  container.bind(ATLAS_CONFIG_TOKEN).toConstantValue({ tenant_id: TENANT });
  container.bind(USER_IDENTITY_RESOLVER_TOKEN).toConstantValue({
    resolve_user: vi
      .fn()
      .mockResolvedValue({ object_id: OWNER, email: MAILBOX, display_name: 'Example User' }),
    resolve_by_object_id: vi.fn(),
  });
  container.bind(workload.catalog_token).toConstantValue(ports.catalog ?? {});
  container.bind(workload.restore_token).toConstantValue(ports.restore ?? {});
  const program = new Command().exitOverride().configureOutput({ writeErr: () => {} });
  workload.register(program, () => container);
  return program.parseAsync([workload.name, ...argv], { from: 'user' });
}
