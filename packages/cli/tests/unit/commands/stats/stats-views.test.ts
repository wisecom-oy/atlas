import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  capture_stdout,
  type CapturedStdout,
} from '@wisecom/atlas-types/testing/process-io/captured-stdout';
import { print_bucket_stats, print_mailbox_stats } from '@/commands/stats/outlook.view';
import { print_drive_stats } from '@/commands/stats/drive.view';
import { bucket_stats, drive_stats, mailbox_stats } from './stats-fixtures';

let stdout: CapturedStdout;

beforeEach(() => {
  stdout = capture_stdout();
});

afterEach(() => {
  stdout.restore();
});

describe('print_bucket_stats', () => {
  it('shows the tenant, the mailbox count and the monthly breakdown', async () => {
    await print_bucket_stats(bucket_stats());

    const text = stdout.text();
    expect(text).toContain('Tenant: tenant-1');
    expect(text).toMatch(/Mailboxes:\s+3/);
    expect(text).toMatch(/Messages:\s+420/);
    expect(text).toContain('Monthly Breakdown');
    expect(text).toContain('2026-05');
  });

  it('omits the monthly table when there is no history', async () => {
    await print_bucket_stats(bucket_stats({ monthly_breakdown: [] }));

    expect(stdout.text()).not.toContain('Monthly Breakdown');
  });
});

describe('print_mailbox_stats', () => {
  it('shows the folder table and no mailbox count for a single mailbox', async () => {
    await print_mailbox_stats(mailbox_stats());

    const text = stdout.text();
    expect(text).toContain('Mailbox: owner-1');
    expect(text).toContain('Folders');
    expect(text).toContain('folder-inbox');
    expect(text).toContain('2026-04');
    expect(text).not.toContain('Mailboxes');
  });

  it('omits both tables for a mailbox with no folders or history', async () => {
    await print_mailbox_stats(mailbox_stats({ folders: [], monthly_breakdown: [] }));

    const text = stdout.text();
    expect(text).not.toContain('Folders');
    expect(text).not.toContain('Monthly Breakdown');
  });
});

describe('print_drive_stats', () => {
  it('labels SharePoint owners as sites and falls back to the owner id without a label', async () => {
    await print_drive_stats(drive_stats('sharepoint'), 20);

    const text = stdout.text();
    expect(text).toMatch(/Sites:\s+2/);
    expect(text).toContain('user@example.com');
    expect(text).toContain('owner-b');
    expect(text).toContain('2026-05-01T00:00:00Z');
  });

  it('labels OneDrive owners as owners and omits empty tables', async () => {
    await print_drive_stats(drive_stats('onedrive', { owners: [], monthly_breakdown: [] }), 20);

    const text = stdout.text();
    expect(text).toMatch(/Owners:\s+2/);
    expect(text).not.toContain('Monthly Breakdown');
    expect(text).not.toContain('Last backup');
  });
});
