import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { Command } from 'commander';
import { Container } from 'inversify';
import 'reflect-metadata';
import { ATLAS_CONFIG_TOKEN } from '@wisecom/atlas-core';
import {
  NotFoundError,
  TEAMS_CATALOG_USE_CASE_TOKEN,
  type TeamsSnapshotIndex,
  type TeamsSnapshotListing,
} from '@wisecom/atlas-types';
import {
  capture_stdout,
  type CapturedStdout,
} from '@wisecom/atlas-types/testing/process-io/captured-stdout';
import { EXIT_CONTENT_UNREADABLE } from '@/command-unreadable-objects';
import { register_teams_command } from '@/commands/teams/teams.command';

/** Issue #1054: `atlas teams read` without `--channel` lists the snapshot's channel IDs. */

const TENANT = 'tenant-1';
const TEAM = 'team-1';
const SNAPSHOT = 'teams-snap-2-abc';
const GENERAL = '19:general-1@thread.tacv2';
const PRIVATE = '19:private-1@thread.tacv2';
const UNREADABLE_KEY = 'teams/manifests/team-1/teams-snap-9-zzz.json';

function snapshot_index(snapshot_id: string): TeamsSnapshotIndex {
  const channel = { shard_key: 'k', shard_checksum: 'c', message_count: 4, size_bytes: 100 };
  return {
    id: `${TEAM}-${snapshot_id}`,
    format_version: 1,
    tenant_id: TENANT,
    team_id: TEAM,
    snapshot_id,
    created_at: new Date('2026-05-01T08:00:00Z'),
    team: { id: TEAM },
    members: [],
    channels: [
      { ...channel, channel_id: GENERAL, display_name: 'General', thread_count: 3 },
      {
        ...channel,
        channel_id: PRIVATE,
        display_name: 'Merger planning',
        thread_count: 1,
        deleted_at: '2026-04-01T00:00:00Z',
      },
    ],
    incomplete_channel_ids: [PRIVATE],
    totals: { thread_count: 4, message_count: 8, size_bytes: 200 },
  } as TeamsSnapshotIndex;
}

function listing(overrides: Partial<TeamsSnapshotListing> = {}): TeamsSnapshotListing {
  return {
    indexes: [snapshot_index('teams-snap-1-abc'), snapshot_index(SNAPSHOT)],
    unreadable_keys: [],
    unsupported_keys: [],
    ...overrides,
  };
}

let list_teams_snapshots: Mock;
let read_channel_page: Mock;
let stdout: CapturedStdout;
let log_lines: string[];
let error_lines: string[];
/** stdout and stderr lines in the order they were written. */
let all_lines: string[];

function run(...argv: string[]): Promise<Command> {
  const container = new Container();
  container.bind(ATLAS_CONFIG_TOKEN).toConstantValue({ tenant_id: TENANT });
  container
    .bind(TEAMS_CATALOG_USE_CASE_TOKEN)
    .toConstantValue({ list_teams_snapshots, read_channel_page });
  const program = new Command().exitOverride().configureOutput({ writeErr: () => {} });
  register_teams_command(program, () => container);
  return program.parseAsync(['teams', 'read', '--team', TEAM, '-s', SNAPSHOT, ...argv], {
    from: 'user',
  });
}

beforeEach(() => {
  list_teams_snapshots = vi.fn().mockResolvedValue(listing());
  read_channel_page = vi.fn();
  log_lines = [];
  error_lines = [];
  all_lines = [];
  vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
    log_lines.push(args.join(' '));
    all_lines.push(args.join(' '));
  });
  const capture_error = (...args: unknown[]): void => {
    error_lines.push(args.join(' '));
    all_lines.push(args.join(' '));
  };
  vi.spyOn(console, 'warn').mockImplementation(capture_error);
  vi.spyOn(console, 'error').mockImplementation(capture_error);
  stdout = capture_stdout({ columns: 80 });
});

afterEach(() => {
  stdout.restore();
  vi.restoreAllMocks();
  process.exitCode = undefined;
});

describe('atlas teams read without --channel', () => {
  it('lists the channels of that snapshot from the stored indexes, reading no channel', async () => {
    await run();

    expect(list_teams_snapshots).toHaveBeenCalledWith(TENANT, TEAM);
    expect(read_channel_page).not.toHaveBeenCalled();
    expect(log_lines).toContain(GENERAL);
    expect(log_lines).toContain(PRIVATE);
    const text = log_lines.join('\n');
    expect(text).toMatch(/HIDDEN\s+3 thread\(s\)/);
    expect(text).toMatch(
      /HIDDEN\s+1 thread\(s\)\s+\[deleted 2026-04-01T00:00:00Z\] \[incomplete\]/,
    );
  });

  it('hides channel names unless -N is given', async () => {
    await run();
    expect(log_lines.join('\n')).not.toContain('Merger planning');

    log_lines.length = 0;
    await run('-N');
    const text = log_lines.join('\n');
    expect(text).toMatch(/General\s+3 thread\(s\)/);
    expect(text).toContain('Merger planning');
  });

  it('prints the channels as JSON with --json, without storage keys or names', async () => {
    await run('--json');

    expect(log_lines).toHaveLength(1);
    const record = JSON.parse(log_lines[0]!) as {
      snapshot_id: string;
      channels: Record<string, unknown>[];
    };
    expect(record.snapshot_id).toBe(SNAPSHOT);
    expect(record.channels).toEqual([
      expect.objectContaining({ channel_id: GENERAL, incomplete: false, thread_count: 3 }),
      expect.objectContaining({ channel_id: PRIVATE, incomplete: true, thread_count: 1 }),
    ]);
    for (const channel of record.channels) expect(channel).not.toHaveProperty('display_name');
    expect(log_lines[0]).not.toContain('Merger planning');
    expect(log_lines[0]).not.toContain('shard_key');
    expect(stdout.text()).toBe('');
  });

  it('includes channel names in the JSON only with -N', async () => {
    await run('--json', '-N');

    const record = JSON.parse(log_lines[0]!) as { channels: Record<string, unknown>[] };
    expect(record.channels.map((channel) => channel['display_name'])).toEqual([
      'General',
      'Merger planning',
    ]);
  });

  it('warns that --cursor and --limit need --channel', async () => {
    await run('--limit', '5');

    expect(error_lines.join('\n')).toContain('--cursor and --limit apply only with --channel');
  });

  it('refuses a snapshot the team does not have with NotFoundError', async () => {
    list_teams_snapshots.mockResolvedValue(
      listing({ indexes: [snapshot_index('teams-snap-1-abc')] }),
    );

    await expect(run()).rejects.toBeInstanceOf(NotFoundError);
  });

  it('names unreadable indexes and exits 9 when the snapshot may be one of them', async () => {
    list_teams_snapshots.mockResolvedValue(
      listing({ indexes: [], unreadable_keys: [UNREADABLE_KEY] }),
    );

    await run();

    expect(error_lines.join('\n')).toContain(UNREADABLE_KEY);
    expect(process.exitCode).toBe(EXIT_CONTENT_UNREADABLE);
  });

  it('lists a snapshot it found, then names another unreadable index and exits 9', async () => {
    list_teams_snapshots.mockResolvedValue(listing({ unreadable_keys: [UNREADABLE_KEY] }));

    await run();

    const listed = all_lines.indexOf(PRIVATE);
    const reported = all_lines.findIndex((line) => line.includes(UNREADABLE_KEY));
    expect(listed).toBeGreaterThanOrEqual(0);
    expect(all_lines).toContain(GENERAL);
    expect(reported).toBeGreaterThan(listed);
    expect(process.exitCode).toBe(EXIT_CONTENT_UNREADABLE);
  });
});
