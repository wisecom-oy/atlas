import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Command } from 'commander';
import { Container } from 'inversify';
import 'reflect-metadata';
import { register_onedrive_command } from '@/commands/onedrive/onedrive.command';
import { register_teams_command } from '@/commands/teams/teams.command';
import { execute_onedrive_verify } from '@/commands/onedrive/command.handlers';
import { execute_teams_verify } from '@/commands/teams/data-ops.handlers';
import type * as OnedriveCommandHandlersModule from '@/commands/onedrive/command.handlers';
import type * as TeamsDataOpsHandlersModule from '@/commands/teams/data-ops.handlers';

vi.mock('@/commands/onedrive/command.handlers', async (original) => ({
  ...(await original<typeof OnedriveCommandHandlersModule>()),
  execute_onedrive_verify: vi.fn(async () => {}),
}));
vi.mock('@/commands/teams/data-ops.handlers', async (original) => ({
  ...(await original<typeof TeamsDataOpsHandlersModule>()),
  execute_teams_verify: vi.fn(async () => {}),
}));

/** The flag must be registered on the command, not only accepted by the handler (issue #1052). */
describe('verify --fast is registered for OneDrive and Teams', () => {
  let program: Command;

  beforeEach(() => {
    vi.mocked(execute_onedrive_verify).mockClear();
    vi.mocked(execute_teams_verify).mockClear();
    const container = new Container();
    program = new Command();
    program.exitOverride();
    register_onedrive_command(program, () => container);
    register_teams_command(program, () => container);
  });

  it('parses --fast on atlas onedrive verify', async () => {
    await program.parseAsync(['onedrive', 'verify', '-o', 'owner-1', '-s', 'od-snap-1', '--fast'], {
      from: 'user',
    });

    expect(vi.mocked(execute_onedrive_verify).mock.calls[0]?.[1]).toMatchObject({ fast: true });
  });

  it('parses --fast on atlas teams verify', async () => {
    await program.parseAsync(['teams', 'verify', '--team', 'team-a', '-s', 'snap', '--fast'], {
      from: 'user',
    });

    expect(vi.mocked(execute_teams_verify).mock.calls[0]?.[1]).toMatchObject({ fast: true });
  });

  it('leaves fast unset without the flag', async () => {
    await program.parseAsync(['teams', 'verify', '--team', 'team-a', '-s', 'snap'], {
      from: 'user',
    });

    expect(vi.mocked(execute_teams_verify).mock.calls[0]?.[1]).not.toHaveProperty('fast');
  });
});
