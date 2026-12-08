import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Container } from 'inversify';
import 'reflect-metadata';
import {
  TEAMS_BACKUP_USE_CASE_TOKEN,
  TEAMS_CATALOG_USE_CASE_TOKEN,
  type TeamsBackupResult,
  type TeamsSnapshotIndex,
} from '@wisecom/atlas-types';
import { ATLAS_CONFIG_TOKEN } from '@wisecom/atlas-core';
import {
  capture_stdout,
  type CapturedStdout,
} from '@wisecom/atlas-types/testing/process-io/captured-stdout';
import {
  execute_teams_backup,
  execute_teams_list_snapshots,
  execute_teams_list_teams,
} from '@/commands/teams/command.handlers';

let container: Container;
let catalog: {
  list_teams: ReturnType<typeof vi.fn>;
  list_teams_snapshots: ReturnType<typeof vi.fn>;
};
let backup_team: ReturnType<typeof vi.fn>;
let stdout: CapturedStdout;
let console_lines: string[];

const logged = (): string => console_lines.join('\n');

function index(snapshot_id: string, incomplete: string[] = []): TeamsSnapshotIndex {
  return {
    snapshot_id,
    created_at: new Date('2026-05-01T08:00:00Z'),
    channels: [{}, {}],
    totals: { thread_count: 14, size_bytes: 9000 },
    incomplete_channel_ids: incomplete,
  } as unknown as TeamsSnapshotIndex;
}

beforeEach(() => {
  catalog = {
    list_teams: vi.fn().mockResolvedValue([]),
    list_teams_snapshots: vi.fn(),
  };
  backup_team = vi.fn();
  container = new Container();
  container.bind(ATLAS_CONFIG_TOKEN).toConstantValue({ tenant_id: 'tenant-1' });
  container.bind(TEAMS_CATALOG_USE_CASE_TOKEN).toConstantValue(catalog);
  container.bind(TEAMS_BACKUP_USE_CASE_TOKEN).toConstantValue({ backup_team });
  console_lines = [];
  const capture = (...args: unknown[]): void => {
    console_lines.push(args.join(' '));
  };
  vi.spyOn(console, 'log').mockImplementation(capture);
  vi.spyOn(console, 'warn').mockImplementation(capture);
  vi.spyOn(console, 'error').mockImplementation(capture);
  stdout = capture_stdout({ columns: 160 });
});

afterEach(() => {
  stdout.restore();
  vi.restoreAllMocks();
  process.exitCode = undefined;
});

describe('execute_teams_list_teams', () => {
  it('tabulates every team the tenant exposes, with a blank name when Graph gives none', async () => {
    catalog.list_teams.mockResolvedValue([
      { id: 'team-a', displayName: 'Example Team' },
      { id: 'team-b' },
    ]);

    await execute_teams_list_teams(container, {});

    expect(catalog.list_teams).toHaveBeenCalledWith('tenant-1');
    const text = stdout.text();
    expect(text).toMatch(/team-a\s+Example Team/);
    expect(text).toContain('team-b');
    expect(logged()).toContain('2 team(s) found.');
  });

  it('says so when the tenant has no teams', async () => {
    await execute_teams_list_teams(container, { tenant: 'tenant-2' });

    expect(catalog.list_teams).toHaveBeenCalledWith('tenant-2');
    expect(logged()).toContain('No teams found.');
  });
});

describe('execute_teams_list_snapshots', () => {
  it('prints each snapshot with its counts and flags one with incomplete channels', async () => {
    catalog.list_teams_snapshots.mockResolvedValue({
      indexes: [index('snap-2', ['channel-1']), index('snap-1')],
      unreadable_keys: [],
      unsupported_keys: [],
    });

    await execute_teams_list_snapshots(container, { team: 'team-a' });

    expect(catalog.list_teams_snapshots).toHaveBeenCalledWith('tenant-1', 'team-a');
    const text = stdout.text();
    expect(text).toMatch(/snap-2\s+2026-05-01T08:00:00\.000Z\s+2\s+14\s+9000\s+Incomplete/);
    expect(text).toMatch(/snap-1\s+2026-05-01T08:00:00\.000Z\s+2\s+14\s+9000\s*\n/);
  });
});

describe('execute_teams_backup run detail', () => {
  it('logs each channel read, the request classes and the deleted thread count', async () => {
    backup_team.mockResolvedValue({
      team_id: 'team-a',
      snapshot: { snapshot_id: 'snap-1' },
      interrupted: false,
      summary: {
        healthy: true,
        channels_scanned: 2,
        channels_full_read: 1,
        threads_changed: 4,
        messages_stored: 9,
        messages_deduplicated: 1,
        threads_deleted: 2,
        hosted_content_stored: 0,
        cursor_updated: true,
        snapshot_created: true,
        errors: [],
        warnings: [],
        elapsed_ms: 1200,
        channels: [
          {
            channel_id: 'channel-1',
            outcome: 'completed',
            read_mode: 'delta',
            roots_applied: 3,
            resumed_from_checkpoint: false,
            elapsed_ms: 1,
          },
          {
            channel_id: 'channel-2',
            outcome: 'skipped',
            roots_applied: 0,
            resumed_from_checkpoint: false,
            elapsed_ms: 1,
          },
        ],
        requests: {
          messages: { requests: 12, throttled: 1, achieved_rps: 4.25 },
          default: { requests: 3, throttled: 0, achieved_rps: 1 },
        },
      },
    } as unknown as TeamsBackupResult);

    await execute_teams_backup(container, {
      tenant: '00000000-0000-0000-0000-000000000001',
      team: ['team-a'],
    });

    expect(logged()).toContain('  channel-1: completed, delta read, 3 root(s)');
    expect(logged()).toContain('  channel-2: skipped, 0 root(s)');
    expect(logged()).toContain('Requests (messages): 12 at 4.3/s, throttled 1');
    expect(logged()).toContain('Snapshot snap-1 created');
    expect(stdout.text()).toContain('deleted');
  });
});
