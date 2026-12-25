import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Command } from 'commander';
import { Container } from 'inversify';
import { ATLAS_CONFIG_TOKEN, GRAPH_IDENTITY_RESOLVER_TOKEN, logger } from '@wisecom/atlas-core';
import {
  CALENDAR_RESTORE_USE_CASE_TOKEN,
  CONTACTS_RESTORE_USE_CASE_TOKEN,
  ONEDRIVE_RESTORE_USE_CASE_TOKEN,
  RESTORE_USE_CASE_TOKEN,
  SHAREPOINT_CONNECTOR_TOKEN,
  SHAREPOINT_RESTORE_USE_CASE_TOKEN,
  USER_IDENTITY_RESOLVER_TOKEN,
} from '@wisecom/atlas-types';
import { register_calendar_command } from '@/commands/calendar/calendar.command';
import { register_contacts_command } from '@/commands/contacts/contacts.command';
import { register_onedrive_command } from '@/commands/onedrive/onedrive.command';
import { register_outlook_command } from '@/commands/outlook/outlook.command';
import { register_sharepoint_command } from '@/commands/sharepoint/sharepoint.command';

const compose_target_container = vi.hoisted(() => vi.fn());
vi.mock('@/container', () => ({ compose_target_container }));

const SITE_ID = 'contoso.sharepoint.com,00000000-0000-0000-0000-0000000000a1,b1';

const COMMANDS = [
  {
    name: 'outlook restore -s',
    register: register_outlook_command,
    args: ['outlook', 'restore', '-s', 'snap-1'],
    option: '-T',
    flag: '-T/--target',
    token: RESTORE_USE_CASE_TOKEN,
    method: 'restore_snapshot',
    target_field: 'target_mailbox',
  },
  {
    name: 'outlook restore -m',
    register: register_outlook_command,
    args: ['outlook', 'restore', '-m', 'src-id'],
    option: '--target',
    flag: '-T/--target',
    token: RESTORE_USE_CASE_TOKEN,
    method: 'restore_mailbox',
    target_field: 'target_mailbox',
  },
  {
    name: 'calendar restore',
    register: register_calendar_command,
    args: ['calendar', 'restore', '-m', 'src-id', '-s', 'snap-1'],
    option: '-T',
    flag: '-T/--target',
    token: CALENDAR_RESTORE_USE_CASE_TOKEN,
    method: 'restore_calendar',
    target_field: 'target_mailbox_id',
  },
  {
    name: 'contacts restore',
    register: register_contacts_command,
    args: ['contacts', 'restore', '-m', 'src-id', '-s', 'snap-1'],
    option: '-T',
    flag: '-T/--target',
    token: CONTACTS_RESTORE_USE_CASE_TOKEN,
    method: 'restore_contacts',
    target_field: 'target_mailbox_id',
  },
  {
    name: 'onedrive restore',
    register: register_onedrive_command,
    args: ['onedrive', 'restore', '-o', 'src-id', '-s', 'snap-1'],
    option: '--target-owner',
    flag: '--target-owner',
    token: ONEDRIVE_RESTORE_USE_CASE_TOKEN,
    method: 'restore_onedrive',
    target_field: 'target_owner_id',
  },
  {
    name: 'sharepoint restore',
    register: register_sharepoint_command,
    args: ['sharepoint', 'restore', '--site', SITE_ID, '-s', 'snap-1'],
    option: '--target-site',
    flag: '--target-site',
    token: SHAREPOINT_RESTORE_USE_CASE_TOKEN,
    method: 'restore_sharepoint',
    target_field: 'target_site_id',
  },
] as const;

type RestoreCommand = (typeof COMMANDS)[number];

/** Runs one restore command against a stub that stops the run as soon as the use case is called. */
async function run_restore(
  command: RestoreCommand,
  extra_args: string[],
): Promise<{
  restore: ReturnType<typeof vi.fn>;
  live_lookup: ReturnType<typeof vi.fn>;
  error: unknown;
}> {
  const restore = vi.fn().mockRejectedValue(new Error('restore reached'));
  const live_lookup = vi.fn().mockRejectedValue(new Error('live lookup reached'));
  const container = new Container();
  container.bind(ATLAS_CONFIG_TOKEN).toConstantValue({ tenant_id: 'tenant-src' });
  container.bind(command.token).toConstantValue({ [command.method]: restore });
  container.bind(USER_IDENTITY_RESOLVER_TOKEN).toConstantValue({ resolve_user: live_lookup });
  container.bind(GRAPH_IDENTITY_RESOLVER_TOKEN).toConstantValue({ resolve_user: live_lookup });
  container.bind(SHAREPOINT_CONNECTOR_TOKEN).toConstantValue({ resolve_site: live_lookup });
  compose_target_container.mockReturnValue(container);

  const program = new Command();
  command.register(program, () => container);
  const error = await program
    .parseAsync([...command.args, ...extra_args], { from: 'user' })
    .then(() => undefined)
    .catch((err: unknown) => err);
  return { restore, live_lookup, error };
}

describe('a restore target that is empty (issue #1137)', () => {
  let warn: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    compose_target_container.mockReset();
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => vi.restoreAllMocks());

  describe.each(COMMANDS)('$name', (command) => {
    it.each([
      ['omitted', []],
      ['empty', [command.option, '']],
      ['whitespace-only', [command.option, ' \t ']],
    ])('refuses --target-profile when the target is %s', async (_case, target_args) => {
      const { restore, live_lookup, error } = await run_restore(command, [
        ...target_args,
        '--target-profile',
        'ops',
      ]);

      expect((error as Error).message).toContain(`--target-profile requires ${command.flag}:`);
      expect(compose_target_container).not.toHaveBeenCalled();
      expect(live_lookup).not.toHaveBeenCalled();
      expect(restore).not.toHaveBeenCalled();
    });

    it('restores to the default destination on an empty target, and says so', async () => {
      const { restore, error } = await run_restore(command, [command.option, '']);

      expect((error as Error).message).toBe('restore reached');
      expect(restore.mock.calls[0]?.at(-1)).not.toHaveProperty(command.target_field);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining(`${command.flag} is empty`));
    });

    it('refuses a whitespace-only target without --target-profile', async () => {
      const { restore, live_lookup, error } = await run_restore(command, [command.option, '  ']);

      expect((error as Error).message).toContain(`${command.flag} contains only whitespace`);
      expect(live_lookup).not.toHaveBeenCalled();
      expect(restore).not.toHaveBeenCalled();
    });

    it('does not warn when the target is omitted', async () => {
      const { restore } = await run_restore(command, []);

      expect(restore).toHaveBeenCalledOnce();
      expect(warn).not.toHaveBeenCalled();
    });
  });
});
