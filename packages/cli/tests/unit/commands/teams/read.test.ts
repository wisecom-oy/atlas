import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { Command } from 'commander';
import { Container } from 'inversify';
import 'reflect-metadata';
import { ATLAS_CONFIG_TOKEN } from '@wisecom/atlas-core';
import {
  ConfigError,
  NotFoundError,
  TEAMS_CATALOG_USE_CASE_TOKEN,
  UnreadableObjectsError,
  type TeamsChannelPage,
  type TeamsStoredMessage,
} from '@wisecom/atlas-types';
import {
  capture_stdout,
  type CapturedStdout,
} from '@wisecom/atlas-types/testing/process-io/captured-stdout';
import { EXIT_CONTENT_UNREADABLE } from '@/command-unreadable-objects';
import { register_teams_command } from '@/commands/teams/teams.command';

/** Issue #1054: `atlas teams read` prints one page of a channel's stored threads. */

const TENANT = 'tenant-1';
const TEAM = 'team-1';
const SNAPSHOT = 'teams-snap-1-abc';
const CHANNEL = '19:channel-1@thread.tacv2';
const DAMAGED_KEY = 'teams/messages/team-1/damaged';

function message(id: string, author: string, text: string): TeamsStoredMessage {
  return {
    id,
    kept_version: false,
    message: {
      id,
      createdDateTime: '2026-05-01T08:00:00Z',
      from: { user: { displayName: author } },
      body: { contentType: 'html', content: `<p>${text}</p>` },
    },
    hosted: [],
    hosted_missing: [],
  };
}

function page(next_cursor?: string): TeamsChannelPage {
  return {
    snapshot_id: SNAPSHOT,
    channel_id: CHANNEL,
    threads: [
      {
        root_id: 'm-1',
        root: {
          ...message('m-1', 'Example User', 'Release is on Friday.'),
          hosted: [{ id: 'h-1', content_type: 'image/png' }],
        },
        replies: [
          message('m-2', 'Other User', 'Thanks.'),
          {
            ...message('m-3', 'Third User', 'Removed text'),
            deleted_at: '2026-05-02T08:00:00Z',
          },
        ],
      },
    ],
    ...(next_cursor === undefined ? {} : { next_cursor }),
  };
}

let read_channel_page: Mock;
let stdout: CapturedStdout;
let log_lines: string[];
let error_lines: string[];

/** Parses `atlas [global] teams read --team -s --channel [argv]`, with the root's `--profile`. */
function run_with_globals(global: string[], channel: string, argv: string[]): Promise<Command> {
  const container = new Container();
  container.bind(ATLAS_CONFIG_TOKEN).toConstantValue({ tenant_id: TENANT });
  container.bind(TEAMS_CATALOG_USE_CASE_TOKEN).toConstantValue({ read_channel_page });
  const program = new Command()
    .exitOverride()
    .configureOutput({ writeErr: () => {} })
    .option('--profile <name>');
  register_teams_command(program, () => container);
  return program.parseAsync(
    [...global, 'teams', 'read', '--team', TEAM, '-s', SNAPSHOT, '--channel', channel, ...argv],
    { from: 'user' },
  );
}

function run(...argv: string[]): Promise<Command> {
  return run_with_globals([], CHANNEL, argv);
}

beforeEach(() => {
  read_channel_page = vi.fn().mockResolvedValue(page());
  log_lines = [];
  error_lines = [];
  vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
    log_lines.push(args.join(' '));
  });
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
    error_lines.push(args.join(' '));
  });
  stdout = capture_stdout({ columns: 120 });
});

afterEach(() => {
  stdout.restore();
  vi.restoreAllMocks();
  process.exitCode = undefined;
});

describe('atlas teams read', () => {
  it('reads the first page through the catalog use case', async () => {
    await run();

    expect(read_channel_page).toHaveBeenCalledWith(TENANT, TEAM, SNAPSHOT, CHANNEL, {
      cursor: undefined,
      limit: undefined,
    });
  });

  it('passes --cursor and --limit on to the use case', async () => {
    await run('--cursor', 'opaque-cursor', '--limit', '20');

    expect(read_channel_page).toHaveBeenCalledWith(TENANT, TEAM, SNAPSHOT, CHANNEL, {
      cursor: 'opaque-cursor',
      limit: 20,
    });
  });

  it('decodes a channel ID copied URL-encoded from a Teams link', async () => {
    await run_with_globals([], encodeURIComponent(CHANNEL), []);

    expect(read_channel_page).toHaveBeenCalledWith(TENANT, TEAM, SNAPSHOT, CHANNEL, {
      cursor: undefined,
      limit: undefined,
    });
  });

  it('refuses a channel ID that is not valid URL encoding, before reading storage', async () => {
    const run_bad = run_with_globals([], '19%zz-channel', []);

    await expect(run_bad).rejects.toBeInstanceOf(ConfigError);
    await expect(run_bad).rejects.toThrow('not a channel ID or a valid URL-encoded one');
    expect(read_channel_page).not.toHaveBeenCalled();
  });

  it('refuses a channel ID with one valid and one malformed escape', async () => {
    const run_bad = run_with_globals([], '19%3a%zz', []);

    await expect(run_bad).rejects.toBeInstanceOf(ConfigError);
    await expect(run_bad).rejects.toThrow('--channel 19%3a%zz is not a channel ID');
    expect(read_channel_page).not.toHaveBeenCalled();
  });

  it('prints each root, its replies indented, and what a deleted reply kept', async () => {
    await run();

    const text = log_lines.join('\n');
    expect(text).toContain('2026-05-01T08:00:00Z  Example User');
    expect(text).toContain('  Release is on Friday.');
    expect(text).toContain('[1 hosted content(s) stored]');
    expect(text).toContain('    2026-05-01T08:00:00Z  Other User');
    expect(text).toContain('      Thanks.');
    expect(text).toContain('[deleted 2026-05-02T08:00:00Z]');
    expect(text).toContain('(message deleted)');
    expect(text).not.toContain('Removed text');
  });

  it('prints the command for the next page while more threads follow', async () => {
    read_channel_page.mockResolvedValue(page('next-cursor-1'));

    await run('--limit', '1');

    expect(log_lines).toContain(
      `  atlas teams read --team ${TEAM} -s ${SNAPSHOT} --channel ${CHANNEL} --limit 1 ` +
        '--cursor next-cursor-1',
    );
  });

  it('repeats -t in the next-page command', async () => {
    read_channel_page.mockResolvedValue(page('next-cursor-1'));

    await run('-t', 'tenant-2');

    expect(log_lines).toContain(
      `  atlas teams read --team ${TEAM} -s ${SNAPSHOT} --channel ${CHANNEL} -t tenant-2 ` +
        '--cursor next-cursor-1',
    );
  });

  it.each([
    ['before the subcommand', ['--profile', 'fabrikam'], []],
    ['after the subcommand', [], ['--profile', 'fabrikam']],
  ])('repeats the global --profile given %s in the next-page command', async (_, global, argv) => {
    read_channel_page.mockResolvedValue(page('next-cursor-1'));

    await run_with_globals(global, CHANNEL, argv);

    expect(log_lines).toContain(
      `  atlas teams read --team ${TEAM} -s ${SNAPSHOT} --channel ${CHANNEL} --profile fabrikam ` +
        '--cursor next-cursor-1',
    );
  });

  it('prints no next-page command on the last page', async () => {
    await run();

    expect(log_lines.join('\n')).not.toContain('--cursor');
  });

  it('prints only the page record as JSON with --json, next_cursor included', async () => {
    const json_page = page('next-cursor-1');
    read_channel_page.mockResolvedValue(json_page);

    await run('--json');

    expect(log_lines).toHaveLength(1);
    expect(JSON.parse(log_lines[0]!)).toEqual(json_page);
    expect(stdout.text()).toBe('');
  });

  it('prints the readable part of a page with a damaged message and exits 9 naming its key', async () => {
    const partial = page();
    read_channel_page.mockRejectedValue(
      new UnreadableObjectsError('Stored message is damaged', [DAMAGED_KEY], {
        partial_result: partial,
      }),
    );

    await run('--json');

    expect(JSON.parse(log_lines[0]!)).toEqual(partial);
    expect(error_lines.join('\n')).toContain(DAMAGED_KEY);
    expect(process.exitCode).toBe(EXIT_CONTENT_UNREADABLE);
  });

  it('rejects a damaged channel shard, which has no readable part', async () => {
    const damaged = new UnreadableObjectsError('Channel shard is damaged', [DAMAGED_KEY]);
    read_channel_page.mockRejectedValue(damaged);

    await expect(run()).rejects.toBe(damaged);
  });

  it('rejects a missing snapshot or channel with the NotFoundError of the use case', async () => {
    const missing = new NotFoundError(`Channel ${CHANNEL} not found in snapshot ${SNAPSHOT}`);
    read_channel_page.mockRejectedValue(missing);

    await expect(run()).rejects.toBe(missing);
  });

  it('rejects a limit the use case refuses with its ConfigError', async () => {
    const refused = new ConfigError('limit must be a whole number from 1 to 200');
    read_channel_page.mockRejectedValue(refused);

    await expect(run('--limit', '500')).rejects.toBe(refused);
    expect(read_channel_page).toHaveBeenCalledWith(TENANT, TEAM, SNAPSHOT, CHANNEL, {
      cursor: undefined,
      limit: 500,
    });
  });
});
