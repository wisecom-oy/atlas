import { find_storage_full_error } from '@wisecom/atlas-core/services/shared/error-classification/storage-full';
import { apply_run_retention } from '@wisecom/atlas-core/services/shared/object-lock/run-object-lock';
import { with_run_object_lock } from '@wisecom/atlas-core/services/shared/object-lock/manifest-object-lock';
import { run_with_abort_signal } from '@wisecom/atlas-core/services/shared/graph-traffic/graph-request-context';
import { run_stopping_on_graph_outage } from '@wisecom/atlas-core/services/shared/graph-traffic/graph-outage-latch';
import { availability_probe_of } from '@wisecom/atlas-core/services/shared/graph-traffic/graph-item-attribution';
import { run_with_owner_lease } from '@wisecom/atlas-core/services/lease/run-with-owner-lease';
import {
  begin_operation_progress,
  emit_operation_progress,
  finish_operation_progress,
} from '@wisecom/atlas-core/services/shared/run-lifecycle/operation-progress';
import { inject, injectable } from 'inversify';
import type {
  HeldOwnerLease,
  OwnerLeasePort,
  TeamsBackupOptions,
  TeamsBackupResult,
  TeamsBackupUseCase,
  TeamsChannelCheckpointRepository,
  TeamsChannelCursorRepository,
  TeamsChannelShardRepository,
  TeamsConnector,
  TeamsIndexRepository,
  TenantContext,
  TenantContextFactory,
} from '@wisecom/atlas-types';
import {
  OWNER_LEASE_TOKEN,
  TEAMS_CHANNEL_CHECKPOINT_REPOSITORY_TOKEN,
  TEAMS_CHANNEL_CURSOR_REPOSITORY_TOKEN,
  TEAMS_CHANNEL_SHARD_REPOSITORY_TOKEN,
  TEAMS_CONNECTOR_TOKEN,
  TEAMS_INDEX_REPOSITORY_TOKEN,
  TENANT_CONTEXT_FACTORY_TOKEN,
  attach_unreadable_keys,
} from '@wisecom/atlas-types';
import { build_backup_result } from '@/services/backup/backup-run-result';
import { empty_result } from '@/services/backup/backup-run-summary';
import { process_owned_channels } from '@/services/backup/owned-channel-processing';
import type {
  RunSettings,
  TeamBackupPorts,
  TeamBackupRun,
} from '@/services/backup/team-backup-run';
import { merge_run_channels, persist_team_index } from '@/services/backup/team-index-writer';
import {
  build_run_scope,
  list_team,
  load_starting_point,
} from '@/services/backup/team-run-preparation';
import { extend_run_retention } from '@/services/backup/team-run-retention';
import { save_channel_shards } from '@/services/backup/team-snapshot-persister';
import { resolve_channel_concurrency } from '@/services/backup/resolve-channel-concurrency';
import {
  run_with_teams_request_stats,
  TeamsRequestStats,
} from '@/services/backup/teams-request-stats';
import { normalize_team_id } from '@/services/shared/team-id';
import { assert_tenant_guid } from '@/services/shared/tenant-id';

@injectable()
export class TeamsBackupService implements TeamsBackupUseCase {
  // eslint-disable-next-line max-params -- DI constructor: one injected port per parameter
  constructor(
    @inject(TENANT_CONTEXT_FACTORY_TOKEN) private readonly _tenant_factory: TenantContextFactory,
    @inject(TEAMS_CONNECTOR_TOKEN) private readonly _connector: TeamsConnector,
    @inject(TEAMS_INDEX_REPOSITORY_TOKEN) private readonly _indexes: TeamsIndexRepository,
    @inject(TEAMS_CHANNEL_SHARD_REPOSITORY_TOKEN)
    private readonly _shards: TeamsChannelShardRepository,
    @inject(TEAMS_CHANNEL_CURSOR_REPOSITORY_TOKEN)
    private readonly _cursors: TeamsChannelCursorRepository,
    @inject(TEAMS_CHANNEL_CHECKPOINT_REPOSITORY_TOKEN)
    private readonly _checkpoints: TeamsChannelCheckpointRepository,
    @inject(OWNER_LEASE_TOKEN) private readonly _leases: OwnerLeasePort,
  ) {}

  /**
   * Backs up changed channel messages of a team and records an index of the result. A channel that
   * fails keeps its previous entry and cursor, and the run is reported as unhealthy. A run that
   * throws after loading its baseline rethrows the same error, carrying the damaged index keys it
   * found (`attached_unreadable_keys`), so the caller can still name them (issue #694).
   *
   * The run holds the team's lease from before it reads the baseline until it ends.
   *
   * @throws ConfigError when `tenant_id` is not a GUID, before any Graph call.
   * @throws OwnerBusyError when another operation holds the team's backup.
   * @throws GraphUnavailableError or ThrottledError once a Graph call has spent its retry budget.
   *   The run starts no further Graph calls, commits what it finished, then rejects (issue #881).
   */
  async backup_team(
    tenant_id: string,
    team_id: string,
    options: TeamsBackupOptions = {},
  ): Promise<TeamsBackupResult> {
    assert_tenant_guid(tenant_id);
    const normalized_team_id = normalize_team_id(team_id);
    const settings: RunSettings = {
      stats: new TeamsRequestStats(),
      concurrency: resolve_channel_concurrency(options.concurrency),
      unreadable_keys: [],
    };
    if (begin_operation_progress(options, 'backup', 'teams')) {
      finish_operation_progress(options, 'backup', 'teams', 0, 0);
      return empty_result(normalized_team_id);
    }
    const tenant_ctx = await this._tenant_factory.create(tenant_id);
    try {
      return await run_with_owner_lease(
        this._leases,
        tenant_ctx,
        { workload: 'teams', owner_id: normalized_team_id, operation: 'backup' },
        async (lease) => {
          const retention = await apply_run_retention(tenant_ctx, options.object_lock_request);
          const result = await run_with_abort_signal(options.abort_signal, () =>
            run_stopping_on_graph_outage(
              options.abort_signal,
              () =>
                run_with_teams_request_stats(settings.stats, () =>
                  this.run_backup(retention.ctx, lease, tenant_id, normalized_team_id, options, {
                    ...settings,
                    // Checkpoints are short-lived and rewritten every page: never put them under the run's lock.
                    checkpoint_ctx: tenant_ctx,
                    object_lock: retention.object_lock,
                    extension: retention.extension,
                  }),
                ),
              availability_probe_of(this._connector, { tenant_id, team_id: normalized_team_id }),
            ),
          );
          // Reported whenever the run applied a policy, also when it wrote no snapshot (#987).
          return with_run_object_lock(result, retention.object_lock);
        },
      );
    } catch (err) {
      throw attach_unreadable_keys(find_storage_full_error(err) ?? err, settings.unreadable_keys);
    } finally {
      tenant_ctx.destroy();
    }
  }

  /**
   * One leased run: lists the team, loads its baseline, backs up the owned channels, saves their
   * shards, then writes the index. Shards are saved before the index, so no index points at a
   * missing shard.
   */
  private async run_backup(
    ctx: TenantContext,
    lease: HeldOwnerLease,
    tenant_id: string,
    team_id: string,
    options: TeamsBackupOptions,
    settings: RunSettings,
  ): Promise<TeamsBackupResult> {
    const started = Date.now();
    const ports = this.run_ports();
    const run: TeamBackupRun = {
      ctx,
      lease,
      ports,
      tenant_id,
      team_id,
      options,
      settings,
      backup_at: new Date(),
    };
    const listing = await list_team(run);
    const start = await load_starting_point(run, listing);
    emit_backup_progress(options, 'processing', 0);
    const roots_applied = new Map<string, number>();
    const scope = build_run_scope(run, roots_applied);
    const state = await process_owned_channels(run, scope, listing, start);
    // A channel that lost the lease mid-read was recorded as a failed channel; this stops the run.
    lease.assert_held();
    const saves = await save_channel_shards(ctx, ports.shards, state.results);
    const channels = merge_run_channels(run, listing, start, saves);
    emit_backup_progress(options, 'finalizing', state.attempted);
    const persisted = await persist_team_index(run, listing, start, { state, channels, saves });
    finish_operation_progress(
      options,
      'backup',
      'teams',
      state.attempted,
      state.attempted,
      state.interrupted,
    );
    const result = build_backup_result(run, {
      started,
      listing,
      start,
      scope,
      roots_applied,
      state,
      saves,
      persisted,
    });
    return extend_run_retention(run, settings.extension, start.baseline.previous, result);
  }

  /** The injected ports a run reads from and writes through. */
  private run_ports(): TeamBackupPorts {
    return {
      connector: this._connector,
      indexes: this._indexes,
      shards: this._shards,
      cursors: this._cursors,
      checkpoints: this._checkpoints,
    };
  }
}

/** Reports a backup phase to the progress callback. */
function emit_backup_progress(
  options: TeamsBackupOptions,
  phase: 'processing' | 'finalizing',
  processed: number,
): void {
  emit_operation_progress(options, { operation: 'backup', workload: 'teams', phase, processed });
}
