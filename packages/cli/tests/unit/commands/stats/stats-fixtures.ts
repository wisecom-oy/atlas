import type { BucketStats, DriveStats, MailboxStats } from '@wisecom/atlas-types';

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
