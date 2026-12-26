import { open_owner_erasure } from '@wisecom/atlas-core/services/shared/snapshot-manifests/owner-erasure-record';
import { append_all } from '@wisecom/atlas-core/utils/append-all';
import { create_backup_counters, type BackupRunScope } from '@/services/backup/backup-run-scope';
import { split_owned_channels } from '@/services/backup/channel-entry-merger';
import { load_team_baseline } from '@/services/backup/team-baseline-loader';
import type {
  RunStartingPoint,
  TeamBackupRun,
  TeamListing,
} from '@/services/backup/team-backup-run';
import { probe_unlisted_channels } from '@/services/backup/unlisted-channel-probe';
import { team_ref_of } from '@/services/backup/team-ref-builder';

/**
 * Reads the team, its members and its channels from Graph, and splits the channels by owning
 * tenant. A team that does not name its tenant is taken to belong to the run's tenant.
 */
export async function list_team(run: TeamBackupRun): Promise<TeamListing> {
  const { connector } = run.ports;
  const team_ref = team_ref_of(run);
  const team = await connector.get_team(team_ref);
  const members = await connector.list_team_members(team_ref);
  const all_channels = await connector.list_channels(team_ref);
  const team_tenant = typeof team.tenantId === 'string' ? team.tenantId : run.tenant_id;
  const { owned, warnings: ownership_warnings } = split_owned_channels(all_channels, team_tenant);
  return { team, members, all_channels, owned, ownership_warnings };
}

/**
 * Loads the stored baseline for the owned channels, records its unreadable index keys on the run
 * settings for the failure path, then probes the backed-up channels the listing left out.
 */
export async function load_starting_point(
  run: TeamBackupRun,
  listing: TeamListing,
): Promise<RunStartingPoint> {
  const owner = { workload: 'teams', owner_id: run.team_id } as const;
  const baseline = await load_team_baseline(
    run.ctx,
    { indexes: run.ports.indexes, cursors: run.ports.cursors },
    run.team_id,
    listing.owned.map((channel) => channel.id),
    await open_owner_erasure(run.ctx.storage, owner, run.lease),
  );
  append_all(run.settings.unreadable_keys, baseline.unreadable_keys);
  const unlisted = await probe_unlisted_channels(
    { connector: run.ports.connector, tenant_id: run.tenant_id, team_id: run.team_id },
    baseline.previous,
    listing.all_channels,
  );
  return { baseline, unlisted };
}

/** Builds the scope every channel and thread step reads. Applied roots count into `roots_applied`. */
export function build_run_scope(
  run: TeamBackupRun,
  roots_applied: Map<string, number>,
): BackupRunScope {
  const { options } = run;
  const scope: BackupRunScope = {
    ctx: run.ctx,
    connector: run.ports.connector,
    tenant_id: run.tenant_id,
    team_id: run.team_id,
    backup_at: run.backup_at.toISOString(),
    counters: create_backup_counters(),
    checkpoints: run.ports.checkpoints,
    checkpoint_ctx: run.settings.checkpoint_ctx,
    lease: run.lease,
    progress: {
      roots_applied: (channel_id, count) => {
        roots_applied.set(channel_id, (roots_applied.get(channel_id) ?? 0) + count);
      },
    },
    should_interrupt: () =>
      options.should_interrupt?.() === true || options.abort_signal?.aborted === true,
    force_full: options.force_full === true,
  };
  return scope;
}
