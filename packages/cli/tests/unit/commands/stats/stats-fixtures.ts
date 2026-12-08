import type {
  BucketStats,
  CalendarMailboxStats,
  ContactsMailboxStats,
  DriveStats,
  MailboxStats,
} from '@wisecom/atlas-types';

/** A bucket-wide Outlook result with one month of history. */
export function bucket_stats(overrides: Partial<BucketStats> = {}): BucketStats {
  return {
    tenant_id: 'tenant-1',
    mailbox_count: 3,
    snapshot_count: 7,
    total_messages: 420,
    total_size_bytes: 2048,
    attachment_count: 5,
    attachment_size_bytes: 1024,
    monthly_breakdown: [
      {
        month: '2026-05',
        snapshot_count: 7,
        message_count: 420,
        size_bytes: 2048,
        attachment_count: 5,
        attachment_size_bytes: 1024,
      },
    ],
    aggregation_us: 1500,
    ...overrides,
  };
}

/** A single-mailbox Outlook result with one folder and one month. */
export function mailbox_stats(overrides: Partial<MailboxStats> = {}): MailboxStats {
  return {
    owner_id: 'owner-1',
    snapshot_count: 2,
    total_messages: 12,
    total_size_bytes: 512,
    attachment_count: 1,
    attachment_size_bytes: 128,
    folders: [
      {
        folder_id: 'folder-inbox',
        message_count: 12,
        total_size_bytes: 512,
        attachment_count: 1,
        attachment_size_bytes: 128,
      },
    ],
    monthly_breakdown: [
      {
        month: '2026-04',
        snapshot_count: 2,
        message_count: 12,
        size_bytes: 512,
        attachment_count: 1,
        attachment_size_bytes: 128,
      },
    ],
    aggregation_us: 900,
    ...overrides,
  };
}

/** A OneDrive or SharePoint result with two owners and one month. */
export function drive_stats(
  service: DriveStats['service'],
  overrides: Partial<DriveStats> = {},
): DriveStats {
  return {
    tenant_id: 'tenant-1',
    service,
    owner_count: 2,
    snapshot_count: 4,
    file_count: 30,
    total_size_bytes: 4096,
    owners: [
      {
        owner_id: 'owner-a',
        owner_label: 'user@example.com',
        snapshot_count: 3,
        file_count: 20,
        total_size_bytes: 3072,
        latest_backup_at: '2026-05-01T00:00:00Z',
      },
      { owner_id: 'owner-b', snapshot_count: 1, file_count: 10, total_size_bytes: 1024 },
    ],
    monthly_breakdown: [
      { month: '2026-05', snapshot_count: 4, file_count: 30, total_size_bytes: 4096 },
    ],
    aggregation_us: 700,
    ...overrides,
  };
}

/** The history every Calendar and Contacts fixture shares: two snapshots over two months. */
const MAILBOX_HISTORY = {
  owner_id: 'owner-1',
  snapshot_count: 2,
  first_backup_at: '2026-04-01T00:00:00.000Z',
  latest_backup_at: '2026-05-02T00:00:00.000Z',
  latest_snapshot_id: 'snap-latest',
  aggregation_us: 300,
};

/** One mailbox's Calendar result: two calendars, one of them empty. */
export function calendar_stats(
  overrides: Partial<CalendarMailboxStats> = {},
): CalendarMailboxStats {
  return {
    ...MAILBOX_HISTORY,
    total_events: 3,
    total_size_bytes: 350,
    attachment_count: 1,
    attachment_size_bytes: 50,
    calendars: [
      {
        calendar_id: 'cal-default',
        calendar_name: 'Calendar',
        event_count: 3,
        total_size_bytes: 350,
        attachment_count: 1,
        attachment_size_bytes: 50,
      },
      {
        calendar_id: 'cal-work',
        calendar_name: 'Work',
        event_count: 0,
        total_size_bytes: 0,
        attachment_count: 0,
        attachment_size_bytes: 0,
      },
    ],
    monthly_breakdown: [
      { month: '2026-04', snapshot_count: 1, event_count: 2, size_bytes: 250 },
      { month: '2026-05', snapshot_count: 1, event_count: 3, size_bytes: 350 },
    ],
    ...overrides,
  };
}

/** One mailbox's Contacts result: the default folder and one subfolder. */
export function contacts_stats(
  overrides: Partial<ContactsMailboxStats> = {},
): ContactsMailboxStats {
  return {
    ...MAILBOX_HISTORY,
    total_contacts: 2,
    total_size_bytes: 240,
    photo_count: 1,
    photo_size_bytes: 40,
    folders: [
      {
        folder_id: 'folder-default',
        folder_name: 'Contacts',
        contact_count: 1,
        total_size_bytes: 140,
        photo_count: 1,
        photo_size_bytes: 40,
      },
      {
        folder_id: 'folder-sub',
        folder_name: 'Team/Suppliers',
        contact_count: 1,
        total_size_bytes: 100,
        photo_count: 0,
        photo_size_bytes: 0,
      },
    ],
    monthly_breakdown: [
      { month: '2026-04', snapshot_count: 1, contact_count: 1, size_bytes: 140 },
      { month: '2026-05', snapshot_count: 1, contact_count: 2, size_bytes: 240 },
    ],
    ...overrides,
  };
}
