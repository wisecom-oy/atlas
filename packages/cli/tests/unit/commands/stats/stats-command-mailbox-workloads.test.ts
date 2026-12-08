import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Command } from 'commander';
import { Container } from 'inversify';
import 'reflect-metadata';
import {
  CALENDAR_STATS_USE_CASE_TOKEN,
  CONTACTS_STATS_USE_CASE_TOKEN,
  STATS_USE_CASE_TOKEN,
  USER_IDENTITY_RESOLVER_TOKEN,
  UnreadableObjectsError,
  type CalendarStatsUseCase,
  type ContactsStatsUseCase,
  type StatsUseCase,
} from '@wisecom/atlas-types';
import { ATLAS_CONFIG_TOKEN } from '@wisecom/atlas-core';
import {
  capture_stdout,
  type CapturedStdout,
} from '@wisecom/atlas-types/testing/process-io/captured-stdout';
import { register_stats_command } from '@/commands/stats/stats.command';
import { handle_fatal_error } from '@/fatal-error';
import { calendar_stats, contacts_stats, mailbox_stats } from './stats-fixtures';

let stats: { [K in keyof StatsUseCase]: ReturnType<typeof vi.fn> };
let calendar: { [K in keyof CalendarStatsUseCase]: ReturnType<typeof vi.fn> };
let contacts: { [K in keyof ContactsStatsUseCase]: ReturnType<typeof vi.fn> };
let resolve_user: ReturnType<typeof vi.fn>;
let stdout: CapturedStdout;
let logged: string[];
let errored: string[];

function program(bind_outlook_stats = true): Command {
  const container = new Container();
  container.bind(ATLAS_CONFIG_TOKEN).toConstantValue({ tenant_id: 'tenant-1' });
  if (bind_outlook_stats) container.bind(STATS_USE_CASE_TOKEN).toConstantValue(stats);
  container.bind(CALENDAR_STATS_USE_CASE_TOKEN).toConstantValue(calendar);
  container.bind(CONTACTS_STATS_USE_CASE_TOKEN).toConstantValue(contacts);
  container
    .bind(USER_IDENTITY_RESOLVER_TOKEN)
    .toConstantValue({ resolve_user, resolve_by_object_id: vi.fn() });
  const root = new Command().exitOverride();
  register_stats_command(root, () => container);
  return root;
}

const run = (...args: string[]): Promise<Command> =>
  program().parseAsync(['node', 'atlas', 'stats', ...args]);

beforeEach(() => {
  stats = {
    get_bucket_stats: vi.fn(),
    get_mailbox_stats: vi.fn().mockResolvedValue(mailbox_stats()),
    get_onedrive_stats: vi.fn(),
    get_sharepoint_stats: vi.fn(),
  };
  calendar = { get_calendar_stats: vi.fn().mockResolvedValue(calendar_stats()) };
  contacts = { get_contacts_stats: vi.fn().mockResolvedValue(contacts_stats()) };
  resolve_user = vi.fn().mockResolvedValue({
    object_id: 'owner-1',
    email: 'user@example.com',
    display_name: 'Example User',
  });
  logged = [];
  errored = [];
  vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
    logged.push(args.join(' '));
  });
  vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
    errored.push(args.join(' '));
  });
  stdout = capture_stdout();
});

afterEach(() => {
  stdout.restore();
  vi.restoreAllMocks();
  process.exitCode = undefined;
});

describe('atlas stats --service calendar|contacts', () => {
  it('resolves the --mailbox address and reports that mailbox’s Calendar stats only', async () => {
    await run('-m', 'user@example.com', '--service', 'calendar');

    expect(resolve_user).toHaveBeenCalledWith('tenant-1', 'user@example.com', {
      purpose: 'stored_backups',
    });
    expect(calendar.get_calendar_stats).toHaveBeenCalledWith('tenant-1', 'owner-1');
    expect(stats.get_mailbox_stats).not.toHaveBeenCalled();
    expect(contacts.get_contacts_stats).not.toHaveBeenCalled();
    const text = stdout.text();
    expect(text).toContain('Calendar Statistics');
    expect(text).toContain('Mailbox: owner-1');
    expect(text).toMatch(/Events:\s+3/);
    expect(text).toContain('Work');
  });

  it('uses a --mailbox object id as given for Contacts, without a lookup', async () => {
    await run('--mailbox', 'owner-9', '--service', 'contacts');

    expect(resolve_user).not.toHaveBeenCalled();
    expect(contacts.get_contacts_stats).toHaveBeenCalledWith('tenant-1', 'owner-9');
    expect(stdout.text()).toContain('Team/Suppliers');
  });

  it('reports Calendar stats without resolving the Outlook stats use case', async () => {
    await program(false).parseAsync([
      'node',
      'atlas',
      'stats',
      '-m',
      'owner-1',
      '--service',
      'calendar',
    ]);

    expect(calendar.get_calendar_stats).toHaveBeenCalledWith('tenant-1', 'owner-1');
  });

  it('keeps --mailbox alone on Outlook', async () => {
    await run('-m', 'owner-1');

    expect(stats.get_mailbox_stats).toHaveBeenCalledWith('tenant-1', 'owner-1');
    expect(calendar.get_calendar_stats).not.toHaveBeenCalled();
  });

  it.each(['calendar', 'contacts'])(
    'refuses --service %s without --mailbox before querying',
    async (service) => {
      await expect(run('--service', service)).rejects.toThrow(
        `--service ${service} needs --mailbox`,
      );
      expect(calendar.get_calendar_stats).not.toHaveBeenCalled();
      expect(contacts.get_contacts_stats).not.toHaveBeenCalled();
      expect(stats.get_bucket_stats).not.toHaveBeenCalled();
    },
  );

  it('refuses --service calendar with a OneDrive scope flag', async () => {
    await expect(run('--owner', 'owner-2', '--service', 'calendar')).rejects.toThrow(
      '--service calendar conflicts with the onedrive scope flag',
    );
    expect(calendar.get_calendar_stats).not.toHaveBeenCalled();
  });

  it('prints the bare result as JSON, with the lookup log on stderr', async () => {
    await run('-m', 'user@example.com', '--service', 'contacts', '--json');

    expect(JSON.parse(logged.join('\n'))).toEqual(contacts_stats());
    expect(errored.join('\n')).toContain('Resolved user@example.com -> owner-1');
  });

  it('exits 9 and names the key when a manifest cannot be read', async () => {
    const key = 'calendar/manifests/owner-1/cal-snap-1-abc.json';
    calendar.get_calendar_stats.mockRejectedValue(
      new UnreadableObjectsError('The Calendar manifest does not decrypt or parse', [key]),
    );

    const error = await run('-m', 'owner-1', '--service', 'calendar').catch((err: unknown) => err);
    handle_fatal_error(error);

    expect(process.exitCode).toBe(9);
    expect(errored.join('\n')).toContain(key);
  });
});
