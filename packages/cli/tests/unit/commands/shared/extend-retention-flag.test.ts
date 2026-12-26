import 'reflect-metadata';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Command } from 'commander';
import { Container } from 'inversify';
import { logger } from '@wisecom/atlas-core';
import { register_calendar_command } from '@/commands/calendar/calendar.command';
import { register_contacts_command } from '@/commands/contacts/contacts.command';
import { register_onedrive_command } from '@/commands/onedrive/onedrive.command';
import { register_outlook_command } from '@/commands/outlook/outlook.command';
import { report_retention_extension } from '@/commands/shared/retention-extension-line';
import { register_sharepoint_command } from '@/commands/sharepoint/sharepoint.command';
import { register_teams_command } from '@/commands/teams/teams.command';

/** Issue #1214: every backup command, and no other, extends the retention of reused objects. */

function subcommands_with_flag(register: (program: Command, get: () => Container) => void) {
  const program = new Command();
  register(program, () => new Container());
  return program.commands
    .flatMap((workload) => workload.commands)
    .filter((command) => command.options.some(({ long }) => long === '--extend-retention'))
    .map((command) => command.name());
}

describe('--extend-retention', () => {
  it.each([
    ['outlook', register_outlook_command],
    ['onedrive', register_onedrive_command],
    ['sharepoint', register_sharepoint_command],
    ['teams', register_teams_command],
    ['contacts', register_contacts_command],
    ['calendar', register_calendar_command],
  ])('is an option of %s backup only', (_workload, register) => {
    expect(subcommands_with_flag(register)).toEqual(['backup']);
  });
});

describe('report_retention_extension', () => {
  beforeEach(() => {
    vi.spyOn(logger, 'info').mockImplementation(() => undefined);
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  });
  const report = { extended: 2, already_sufficient: 3, failed: 0, checked_all_content: true };

  it('says nothing for a run that did not extend retention', () => {
    report_retention_extension(undefined);
    expect(logger.info).not.toHaveBeenCalled();
  });

  it('prints the counts, and warns when an object failed', () => {
    report_retention_extension(report);
    expect(logger.info).toHaveBeenCalledWith(
      'Retention of reused objects: 2 extended, 3 already long enough, 0 failed',
    );

    report_retention_extension({ ...report, failed: 1, checked_all_content: false });
    expect(logger.warn).toHaveBeenCalledWith(expect.stringMatching(/1 failed \(content .*\)$/));
  });
});
