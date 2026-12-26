import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Command } from 'commander';
import { Container } from 'inversify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import 'reflect-metadata';
import { ATLAS_CONFIG_TOKEN } from '@wisecom/atlas-core';
import { bind_teams } from '@wisecom/atlas-teams';
import {
  StorageUnavailableError,
  TEAMS_CHANNEL_SHARD_REPOSITORY_TOKEN,
  TEAMS_INDEX_REPOSITORY_TOKEN,
  TENANT_CONTEXT_FACTORY_TOKEN,
} from '@wisecom/atlas-types';
import { handle_fatal_error } from '@/fatal-error';
import { register_teams_command } from '@/commands/teams/teams.command';

/** Issue #1139: a storage outage during `atlas teams save` exits 3, as `atlas teams read` does. */

const SNAPSHOT = 'teams-snap-1-abc';
const TEAM = '00000000-0000-0000-0000-000000000042';

let directory: string;
let printed: string[];

/** The real save service over storage that answers for the index and for nothing after it. */
function container_without_storage(): Container {
  const container = new Container();
  container.bind(ATLAS_CONFIG_TOKEN).toConstantValue({ tenant_id: 'tenant-1' });
  container
    .bind(TENANT_CONTEXT_FACTORY_TOKEN)
    .toConstantValue({ create_readonly: async () => ({ destroy: () => undefined }) });
  bind_teams(container);
  container.rebind(TEAMS_INDEX_REPOSITORY_TOKEN).toConstantValue({
    find_by_snapshot: async () => ({
      snapshot_id: SNAPSHOT,
      channels: [{ channel_id: 'channel-1', shard_key: 'shard-1' }],
    }),
  });
  container.rebind(TEAMS_CHANNEL_SHARD_REPOSITORY_TOKEN).toConstantValue({
    load: async () => {
      throw new StorageUnavailableError('S3 GetObject got no answer after 3 attempt(s)', 3);
    },
  });
  return container;
}

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'atlas-teams-save-'));
  printed = [];
  for (const method of ['log', 'warn', 'error'] as const) {
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      printed.push(args.join(' '));
    });
  }
});

afterEach(async () => {
  vi.restoreAllMocks();
  process.exitCode = undefined;
  await rm(directory, { recursive: true, force: true });
});

describe('atlas teams save during a storage outage', () => {
  it('exits 3 with ATLAS_STORAGE_UNAVAILABLE and writes no archive', async () => {
    const output = join(directory, 'teams.zip');
    const program = new Command().exitOverride();
    register_teams_command(program, container_without_storage);

    await program
      .parseAsync(['teams', 'save', '--team', TEAM, '-s', SNAPSHOT, '--output', output], {
        from: 'user',
      })
      .catch(handle_fatal_error);

    expect(process.exitCode).toBe(3);
    expect(printed.join('\n')).toContain('Atlas code: ATLAS_STORAGE_UNAVAILABLE');
    expect(existsSync(output)).toBe(false);
  });
});
