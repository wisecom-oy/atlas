import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Command } from 'commander';
import { Container } from 'inversify';
import 'reflect-metadata';
import {
  CALENDAR_CATALOG_USE_CASE_TOKEN,
  CALENDAR_DELETION_USE_CASE_TOKEN,
  CALENDAR_VERIFICATION_USE_CASE_TOKEN,
  CONTACTS_CATALOG_USE_CASE_TOKEN,
  CONTACTS_DELETION_USE_CASE_TOKEN,
  CONTACTS_VERIFICATION_USE_CASE_TOKEN,
  USER_IDENTITY_RESOLVER_TOKEN,
} from '@wisecom/atlas-types';
import { ATLAS_CONFIG_TOKEN } from '@wisecom/atlas-core';
import {
  capture_stdout,
  type CapturedStdout,
} from '@wisecom/atlas-types/testing/process-io/captured-stdout';
import { register_calendar_command } from '@/commands/calendar/calendar.command';
import { register_contacts_command } from '@/commands/contacts/contacts.command';

const mocks = vi.hoisted(() => ({ ask_confirmation: vi.fn() }));
vi.mock('@/ui/components/confirm-prompt', () => ({ ask_confirmation: mocks.ask_confirmation }));

const WORKLOADS = [
  {
    name: 'calendar',
    register: register_calendar_command,
    catalog: CALENDAR_CATALOG_USE_CASE_TOKEN,
    deletion: CALENDAR_DELETION_USE_CASE_TOKEN,
    verification: CALENDAR_VERIFICATION_USE_CASE_TOKEN,
    list_method: 'list_calendar_snapshot_summaries',
    verify_method: 'verify_calendar_snapshot',
    count_field: 'total_events',
  },
  {
    name: 'contacts',
    register: register_contacts_command,
    catalog: CONTACTS_CATALOG_USE_CASE_TOKEN,
    deletion: CONTACTS_DELETION_USE_CASE_TOKEN,
    verification: CONTACTS_VERIFICATION_USE_CASE_TOKEN,
    list_method: 'list_contacts_snapshot_summaries',
    verify_method: 'verify_contacts_snapshot',
    count_field: 'total_contacts',
  },
] as const;

type Workload = (typeof WORKLOADS)[number];

const DELETED = {
  deleted_objects: 4,
  deleted_manifests: 1,
  retained_objects: 0,
  retained_manifests: 0,
  failed_objects: 0,
  failed_manifests: 0,
};

let list: ReturnType<typeof vi.fn>;
let verify: ReturnType<typeof vi.fn>;
let deletion: {
  delete_snapshot: ReturnType<typeof vi.fn>;
  delete_mailbox_data: ReturnType<typeof vi.fn>;
};
let stdout: CapturedStdout;
let console_lines: string[];

function run(workload: Workload, ...args: string[]): Promise<Command> {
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
  container.bind(workload.catalog).toConstantValue({ [workload.list_method]: list });
  container.bind(workload.verification).toConstantValue({ [workload.verify_method]: verify });
  container.bind(workload.deletion).toConstantValue(deletion);
  const program = new Command().exitOverride();
  workload.register(program, () => container);
  return program.parseAsync([workload.name, ...args, '-m', 'user@example.com'], { from: 'user' });
}

const logged = (): string => console_lines.join('\n');

beforeEach(() => {
  list = vi.fn().mockResolvedValue([]);
  verify = vi.fn();
  deletion = {
    delete_snapshot: vi.fn().mockResolvedValue(DELETED),
    delete_mailbox_data: vi.fn().mockResolvedValue(DELETED),
  };
  mocks.ask_confirmation.mockReset();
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

describe.each(WORKLOADS)('atlas $name list', (workload) => {
  it('tabulates the resolved mailbox snapshots with their item counts', async () => {
    list.mockResolvedValue([
      {
        snapshot_id: 'snap-5',
        created_at: new Date('2026-05-01T08:00:00Z'),
        manifest_key: 'k',
        entry_count: 17,
        total_size_bytes: 1,
        owner_id: 'owner-1',
        [workload.count_field]: 17,
      },
    ]);

    await run(workload, 'list');

    expect(list).toHaveBeenCalledWith('tenant-1', 'owner-1');
    const text = stdout.text();
    expect(text).toContain('Snapshots');
    expect(text).toMatch(/snap-5\s+2026-05-01T08:00:00\.000Z\s+17/);
  });

  it('says so when the mailbox has no snapshots', async () => {
    await run(workload, 'list');

    expect(logged()).toContain(`No ${workload.name} snapshots found.`);
  });
});

describe.each(WORKLOADS)('atlas $name verify', (workload) => {
  const result = {
    snapshot_id: 'snap-1',
    total_checked: 6,
    passed: 6,
    failed: [],
    unverifiable: [],
  };

  it('passes --fast through and reports a clean snapshot', async () => {
    verify.mockResolvedValue(result);

    await run(workload, 'verify', '-s', 'snap-1', '--fast');

    expect(verify).toHaveBeenCalledWith('tenant-1', 'owner-1', 'snap-1', { fast: true });
    expect(stdout.text()).toMatch(/Checked:\s+6/);
    expect(logged()).toContain('All 6 entries passed verification');
    expect(process.exitCode).toBeUndefined();
  });

  it('lists each failure and exits 1', async () => {
    verify.mockResolvedValue({ ...result, passed: 5, failed: ['item-1: checksum mismatch'] });

    await run(workload, 'verify', '-s', 'snap-1');

    expect(verify).toHaveBeenCalledWith('tenant-1', 'owner-1', 'snap-1', { fast: false });
    expect(logged()).toContain('Failures: 1');
    expect(stdout.text()).toContain('item-1: checksum mismatch');
    expect(process.exitCode).toBe(1);
  });

  it('shows the three reasons apart (issue #1215)', async () => {
    verify.mockResolvedValue({
      ...result,
      passed: 3,
      failed: ['item-1', 'item-2', 'item-3'],
      failures: [
        { id: 'item-1', reason: 'absent' },
        { id: 'item-2', reason: 'damaged' },
        { id: 'item-3', reason: 'unreadable' },
      ],
    });

    await run(workload, 'verify', '-s', 'snap-1');

    expect(stdout.text()).toContain('missing: item-1');
    expect(stdout.text()).toContain('blob mismatch: item-2');
    expect(stdout.text()).toContain('could not be read: item-3');
    expect(logged()).toContain('1 object(s) could not be read');
    expect(process.exitCode).toBe(1);
  });

  it('exits 2 when verification was interrupted', async () => {
    verify.mockResolvedValue({ ...result, passed: 2, interrupted: true });

    await run(workload, 'verify', '-s', 'snap-1');

    expect(logged()).toContain('Verification interrupted before every entry was checked');
    expect(process.exitCode).toBe(2);
  });
});

describe.each(WORKLOADS)('atlas $name delete', (workload) => {
  it('deletes one snapshot without asking when --yes is given', async () => {
    await run(workload, 'delete', '-s', 'snap-1', '--yes');

    expect(logged()).toContain(`This will delete ${workload.name} snapshot snap-1 for owner-1`);
    expect(mocks.ask_confirmation).not.toHaveBeenCalled();
    expect(deletion.delete_snapshot).toHaveBeenCalledWith('tenant-1', 'owner-1', 'snap-1');
    expect(deletion.delete_mailbox_data).not.toHaveBeenCalled();
    expect(logged()).toContain('Deleted 4 object(s), 1 manifest(s)');
  });

  it('deletes every backup of the mailbox once the operator confirms', async () => {
    mocks.ask_confirmation.mockResolvedValue(true);

    await run(workload, 'delete');

    expect(logged()).toContain(
      `This will delete all ${workload.name} data and manifests for owner-1`,
    );
    expect(deletion.delete_mailbox_data).toHaveBeenCalledWith('tenant-1', 'owner-1');
  });

  it('deletes nothing when the operator declines', async () => {
    mocks.ask_confirmation.mockResolvedValue(false);

    await run(workload, 'delete');

    expect(logged()).toContain('Aborted');
    expect(deletion.delete_mailbox_data).not.toHaveBeenCalled();
    expect(deletion.delete_snapshot).not.toHaveBeenCalled();
  });
});
