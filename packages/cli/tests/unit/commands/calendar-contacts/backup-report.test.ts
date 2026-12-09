import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Container } from 'inversify';
import 'reflect-metadata';
import {
  CALENDAR_BACKUP_USE_CASE_TOKEN,
  CONTACTS_BACKUP_USE_CASE_TOKEN,
  USER_IDENTITY_RESOLVER_TOKEN,
} from '@wisecom/atlas-types';
import { ATLAS_CONFIG_TOKEN } from '@wisecom/atlas-core';
import {
  capture_stdout,
  type CapturedStdout,
} from '@wisecom/atlas-types/testing/process-io/captured-stdout';
import { EXIT_PARTIAL } from '@/command-run-outcome';
import { execute_calendar_backup } from '@/commands/calendar/command.handlers';
import { execute_contacts_backup } from '@/commands/contacts/command.handlers';

const WORKLOADS = [
  {
    name: 'calendar',
    token: CALENDAR_BACKUP_USE_CASE_TOKEN,
    method: 'backup_calendar',
    execute: execute_calendar_backup,
    changed: 'events_changed',
    removed: 'events_removed',
    no_content: 'No calendar events found.',
    no_changes: 'No calendar changes detected. Snapshot skipped.',
  },
  {
    name: 'contacts',
    token: CONTACTS_BACKUP_USE_CASE_TOKEN,
    method: 'backup_contacts',
    execute: execute_contacts_backup,
    changed: 'contacts_changed',
    removed: 'contacts_removed',
    no_content: 'No contacts found.',
    no_changes: 'No contact changes detected. Snapshot skipped.',
  },
] as const;

type Workload = (typeof WORKLOADS)[number];

let backup: ReturnType<typeof vi.fn>;
let stdout: CapturedStdout;
let console_lines: string[];

function summary(workload: Workload, overrides: Record<string, unknown> = {}) {
  return {
    [workload.changed]: 3,
    [workload.removed]: 0,
    objects_stored: 2,
    calendars_skipped: 0,
    attachments_skipped: 0,
    errors: [],
    warnings: [],
    healthy: true,
    ...overrides,
  };
}

async function run(
  workload: Workload,
  result: { snapshot?: { snapshot_id: string }; summary: Record<string, unknown> },
): Promise<void> {
  backup = vi.fn().mockResolvedValue({ interrupted: false, ...result });
  const container = new Container();
  container.bind(ATLAS_CONFIG_TOKEN).toConstantValue({ tenant_id: 'tenant-1' });
  container.bind(USER_IDENTITY_RESOLVER_TOKEN).toConstantValue({
    resolve_user: vi.fn().mockResolvedValue({
      object_id: 'owner-1',
      email: 'user@example.com',
      display_name: 'Example User',
    }),
    resolve_by_object_id: vi.fn(),
  });
  container.bind(workload.token).toConstantValue({ [workload.method]: backup });
  await workload.execute(container, { mailbox: 'user@example.com', full: true });
}

const logged = (): string => console_lines.join('\n');

beforeEach(() => {
  console_lines = [];
  const capture = (...args: unknown[]): void => {
    console_lines.push(args.join(' '));
  };
  vi.spyOn(console, 'log').mockImplementation(capture);
  vi.spyOn(console, 'warn').mockImplementation(capture);
  vi.spyOn(console, 'error').mockImplementation(capture);
  stdout = capture_stdout();
});

afterEach(() => {
  stdout.restore();
  vi.restoreAllMocks();
  process.exitCode = undefined;
});

describe.each(WORKLOADS)('$name backup report', (workload) => {
  it('names the mailbox, forces a full crawl and prints the snapshot counters', async () => {
    await run(workload, {
      snapshot: { snapshot_id: 'snap-1' },
      summary: summary(workload, { [workload.removed]: 2 }),
    });

    expect(backup).toHaveBeenCalledWith(
      'tenant-1',
      'owner-1',
      expect.objectContaining({ force_full: true }),
    );
    expect(logged()).toContain('Snapshot snap-1 created');
    const text = stdout.text();
    expect(text).toContain('Example User (owner-1)');
    expect(text).toContain('changed');
    expect(text).toContain('removed');
    expect(logged()).toContain('Status: HEALTHY');
  });

  it('warns that no snapshot exists when the mailbox holds nothing', async () => {
    await run(workload, { summary: summary(workload, { no_snapshot_reason: 'no_content' }) });

    expect(logged()).toContain(workload.no_content);
  });

  it('reports a run with no changes as a skipped snapshot', async () => {
    await run(workload, { summary: summary(workload, { no_snapshot_reason: 'no_changes' }) });

    expect(logged()).toContain(workload.no_changes);
    expect(process.exitCode).toBeUndefined();
  });

  it('says the run was interrupted or failed when there is no snapshot and no reason', async () => {
    await run(workload, { summary: summary(workload) });

    expect(logged()).toContain(
      'No snapshot created: the run was interrupted or every change failed.',
    );
  });
});

describe('calendar backup gaps', () => {
  const [calendar] = WORKLOADS;

  it('names the read-only calendars it skipped', async () => {
    await run(calendar, {
      snapshot: { snapshot_id: 'snap-1' },
      summary: summary(calendar, { calendars_skipped: 2 }),
    });

    expect(logged()).toContain('Skipped 2 read-only calendar(s)');
    expect(process.exitCode).toBeUndefined();
  });

  it('exits partial when attachments were left out', async () => {
    await run(calendar, {
      snapshot: { snapshot_id: 'snap-1' },
      summary: summary(calendar, { attachments_skipped: 3 }),
    });

    expect(logged()).toContain(
      `3 attachment(s) not captured, listed above -- exit ${EXIT_PARTIAL}`,
    );
    expect(process.exitCode).toBe(EXIT_PARTIAL);
  });
});
