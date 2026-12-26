import 'reflect-metadata';

import { Command, CommanderError } from 'commander';
import { Container } from 'inversify';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { ATLAS_CONFIG_TOKEN } from '@wisecom/atlas-core';
import {
  CALENDAR_SAVE_USE_CASE_TOKEN,
  CONTACTS_SAVE_USE_CASE_TOKEN,
  ONEDRIVE_SAVE_USE_CASE_TOKEN,
  SAVE_USE_CASE_TOKEN,
  SHAREPOINT_SAVE_USE_CASE_TOKEN,
  TEAMS_SAVE_USE_CASE_TOKEN,
  USER_IDENTITY_RESOLVER_TOKEN,
} from '@wisecom/atlas-types';
import { register_calendar_command } from '@/commands/calendar/calendar.command';
import { register_contacts_command } from '@/commands/contacts/contacts.command';
import { register_onedrive_command } from '@/commands/onedrive/onedrive.command';
import { register_outlook_command } from '@/commands/outlook/outlook.command';
import { register_sharepoint_command } from '@/commands/sharepoint/sharepoint.command';
import { register_teams_command } from '@/commands/teams/teams.command';

/** Issue #1144: exports are owner-only unless `--output-mode` asks for something else. */
const OWNER = '11111111-1111-1111-1111-111111111111';
const SITE_ID = `00000000-0000-0000-0000-000000000000,${OWNER}`;

const SAVE_COMMANDS = [
  {
    argv: ['outlook', 'save'],
    register: register_outlook_command,
    token: SAVE_USE_CASE_TOKEN,
  },
  {
    argv: ['onedrive', 'save', '-o', OWNER],
    register: register_onedrive_command,
    token: ONEDRIVE_SAVE_USE_CASE_TOKEN,
  },
  {
    argv: ['sharepoint', 'save', '--site', SITE_ID],
    register: register_sharepoint_command,
    token: SHAREPOINT_SAVE_USE_CASE_TOKEN,
  },
  {
    argv: ['teams', 'save', '--team', 'team-1'],
    register: register_teams_command,
    token: TEAMS_SAVE_USE_CASE_TOKEN,
  },
  {
    argv: ['calendar', 'save', '-m', OWNER],
    register: register_calendar_command,
    token: CALENDAR_SAVE_USE_CASE_TOKEN,
  },
  {
    argv: ['contacts', 'save', '-m', OWNER],
    register: register_contacts_command,
    token: CONTACTS_SAVE_USE_CASE_TOKEN,
  },
];

/** Ends a command at the save call: these tests read what the save was asked for, not its report. */
class SaveReached extends Error {}

describe.each(SAVE_COMMANDS)('atlas $argv.0 save --output-mode', ({ argv, register, token }) => {
  let save_snapshot: Mock;
  let program: Command;

  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    save_snapshot = vi.fn().mockRejectedValue(new SaveReached());
    const container = new Container();
    container.bind(ATLAS_CONFIG_TOKEN).toConstantValue({ tenant_id: 'tenant-1' });
    container.bind(token).toConstantValue({ save_snapshot });
    container.bind(USER_IDENTITY_RESOLVER_TOKEN).toConstantValue({ resolve_user: vi.fn() });
    program = new Command();
    register(program, () => container);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** Runs the command and returns the options its save received. */
  async function saved_with(extra: string[]): Promise<Record<string, unknown>> {
    await expect(
      program.parseAsync([...argv, '-s', 'snap-1', ...extra], { from: 'user' }),
    ).rejects.toBeInstanceOf(SaveReached);
    return save_snapshot.mock.calls[0]?.at(-1) as Record<string, unknown>;
  }

  it('hands the mode to the save, read as octal', async () => {
    expect(await saved_with(['--output-mode', '640'])).toMatchObject({ output_mode: 0o640 });
  });

  it('asks for no mode by default, which leaves the archive owner-only', async () => {
    expect(await saved_with([])).not.toHaveProperty('output_mode');
  });

  it('refuses a mode that is not octal before saving', async () => {
    const save = program.commands[0]?.commands.find((command) => command.name() === 'save');
    save?.exitOverride().configureOutput({ writeErr: () => undefined });

    await expect(
      program.parseAsync([...argv, '-s', 'snap-1', '--output-mode', 'u=rw'], { from: 'user' }),
    ).rejects.toBeInstanceOf(CommanderError);

    expect(save_snapshot).not.toHaveBeenCalled();
  });
});
