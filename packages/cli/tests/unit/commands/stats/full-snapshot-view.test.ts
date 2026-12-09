import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  capture_stdout,
  type CapturedStdout,
} from '@wisecom/atlas-types/testing/process-io/captured-stdout';
import { print_calendar_stats, print_contacts_stats } from '@/commands/stats/full-snapshot.view';
import { calendar_stats, contacts_stats } from './stats-fixtures';

let stdout: CapturedStdout;

beforeEach(() => {
  stdout = capture_stdout();
});

afterEach(() => {
  stdout.restore();
});

describe('print_calendar_stats', () => {
  it('shows the history, the newest snapshot totals and both tables', async () => {
    await print_calendar_stats(calendar_stats());

    const text = stdout.text();
    expect(text).toContain('Calendar Statistics');
    expect(text).toMatch(/Snapshots:\s+2/);
    expect(text).toMatch(/First backup:\s+2026-04-01T00:00:00.000Z/);
    expect(text).toMatch(/Latest snapshot:\s+snap-latest/);
    expect(text).toMatch(/Events:\s+3/);
    expect(text).toMatch(/Attachments:\s+1/);
    expect(text).toMatch(/Attachment size:\s+50 B/);
    expect(text).toContain('Calendars (latest snapshot)');
    expect(text).toContain('Work');
    expect(text).toContain("Events and size of each month's newest snapshot");
    expect(text).toContain('2026-05');
  });

  it('says a mailbox was never backed up and omits both tables', async () => {
    await print_calendar_stats(
      calendar_stats({
        snapshot_count: 0,
        first_backup_at: undefined,
        latest_backup_at: undefined,
        latest_snapshot_id: undefined,
        total_events: 0,
        total_size_bytes: 0,
        attachment_count: 0,
        attachment_size_bytes: 0,
        calendars: [],
        monthly_breakdown: [],
      }),
    );

    const text = stdout.text();
    expect(text).toMatch(/Latest backup:\s+never backed up/);
    expect(text).not.toContain('First backup');
    expect(text).not.toContain('Calendars (latest snapshot)');
    expect(text).not.toContain('Monthly Breakdown');
  });
});

describe('print_contacts_stats', () => {
  it('shows contacts, photos and each folder by its path', async () => {
    await print_contacts_stats(contacts_stats());

    const text = stdout.text();
    expect(text).toContain('Contacts Statistics');
    expect(text).toMatch(/Contacts:\s+2/);
    expect(text).toMatch(/Photos:\s+1/);
    expect(text).toMatch(/Photo size:\s+40 B/);
    expect(text).toContain('Folders (latest snapshot)');
    expect(text).toContain('Team/Suppliers');
    expect(text).toContain("Contacts and size of each month's newest snapshot");
  });
});
