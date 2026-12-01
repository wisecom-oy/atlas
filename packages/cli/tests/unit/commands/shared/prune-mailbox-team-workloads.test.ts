import 'reflect-metadata';

import { afterEach, describe, expect, it, vi } from 'vitest';
import { Command } from 'commander';
import { Container } from 'inversify';
import { ATLAS_CONFIG_TOKEN, logger } from '@wisecom/atlas-core';
import {
  CALENDAR_SNAPSHOT_PRUNE_USE_CASE_TOKEN,
  CONTACTS_SNAPSHOT_PRUNE_USE_CASE_TOKEN,
  TEAMS_SNAPSHOT_PRUNE_USE_CASE_TOKEN,
  USER_IDENTITY_RESOLVER_TOKEN,
  type SnapshotPruneResult,
} from '@wisecom/atlas-types';
import { register_calendar_command } from '@/commands/calendar/calendar.command';
import { register_contacts_command } from '@/commands/contacts/contacts.command';
import { register_teams_command } from '@/commands/teams/teams.command';

vi.mock('@/ui/render', () => ({ render_static_view: vi.fn(async () => {}) }));

/** Issue #988: `atlas contacts|calendar|teams prune` reach their own prune use case. */

const MAILBOX = '00000000-0000-0000-0000-00000000abcd';
const TEAM = '00000000-0000-0000-0000-000000000042';

const RESULT: SnapshotPruneResult = {
  deleted_objects: 0,
  deleted_manifests: 0,
  retained_objects: 0,
  retained_manifests: 0,
  failed_objects: 0,
  failed_manifests: 0,
  dry_run: true,
  before: new Date('2026-01-01T00:00:00Z'),
  baseline_snapshot_ids: [],
  removed_snapshot_ids: [],
  retained_manifest_keys: [],
  failed_manifest_keys: [],
  deleted_bytes: 0,
  interrupted: false,
};

function program_with(token: symbol) {
  const prune_snapshots = vi.fn(async () => RESULT);
  const container = new Container();
  container.bind(ATLAS_CONFIG_TOKEN).toConstantValue({ tenant_id: 'tenant-1' });
  container.bind(token).toConstantValue({ prune_snapshots });
  container.bind(USER_IDENTITY_RESOLVER_TOKEN).toConstantValue({ resolve_user: vi.fn() });
  const program = new Command().exitOverride();
  register_contacts_command(program, () => container);
  register_calendar_command(program, () => container);
  register_teams_command(program, () => container);
  return { program, prune_snapshots };
}

describe('prune for Contacts, Calendar and Teams', () => {
  afterEach(() => {
    process.exitCode = undefined;
    vi.restoreAllMocks();
  });

  it.each([
    ['contacts', CONTACTS_SNAPSHOT_PRUNE_USE_CASE_TOKEN, ['-m', MAILBOX], MAILBOX],
    ['calendar', CALENDAR_SNAPSHOT_PRUNE_USE_CASE_TOKEN, ['-m', MAILBOX], MAILBOX],
    ['teams', TEAMS_SNAPSHOT_PRUNE_USE_CASE_TOKEN, ['--team', TEAM], TEAM],
  ])(
    'atlas %s prune --dry-run passes the owner and cut-off',
    async (workload, token, owner, id) => {
      vi.spyOn(logger, 'info').mockImplementation(() => {});
      vi.spyOn(logger, 'success').mockImplementation(() => {});
      const { program, prune_snapshots } = program_with(token);

      await program.parseAsync([
        'node',
        'atlas',
        workload,
        'prune',
        ...owner,
        '--before',
        '2026-01-01',
        '--dry-run',
      ]);

      expect(prune_snapshots).toHaveBeenCalledWith('tenant-1', id, {
        before: new Date('2026-01-01T00:00:00.000Z'),
        dry_run: true,
      });
    },
  );
});
