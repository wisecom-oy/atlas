import { find_storage_full_error } from '@wisecom/atlas-core/services/shared/storage-full';
import { apply_run_retention } from '@wisecom/atlas-core/services/shared/run-object-lock';
import { with_run_object_lock } from '@wisecom/atlas-core/services/shared/manifest-object-lock';
import { run_with_abort_signal } from '@wisecom/atlas-core/services/shared/graph-request-context';
import { run_stopping_on_graph_outage } from '@wisecom/atlas-core/services/shared/graph-outage-latch';
import { run_with_owner_lease } from '@wisecom/atlas-core/services/lease/run-with-owner-lease';
import {
  begin_operation_progress,
  emit_operation_progress,
  finish_operation_progress,
} from '@wisecom/atlas-core/services/shared/operation-progress';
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
  TeamsGraphResource,
  TeamsIndexRepository,
  TenantContext,
  TenantContextFactory,
  ManifestObjectLockPolicy,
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
import { create_backup_counters, type BackupRunScope } from '@/services/backup/backup-run-scope';
import { build_channel_run_reports } from '@/services/backup/backup-run-report';
import {
  empty_result,
  pending_failed_roots,
  summarize_run,
  type RunReport,
} from '@/services/backup/backup-run-summary';
import {
  all_channels_foreign_errors,
  merge_channel_entries,
  merge_incomplete_channel_ids,
  split_owned_channels,
} from '@/services/backup/channel-entry-merger';
import { process_channels, select_channels } from '@/services/backup/channel-run-loop';
import { probe_unlisted_channels } from '@/services/backup/unlisted-channel-probe';
import { load_team_baseline } from '@/services/backup/team-baseline-loader';
import {
  persist_team_snapshot,
  save_channel_shards,
} from '@/services/backup/team-snapshot-persister';
import { resolve_channel_concurrency } from '@/services/backup/resolve-channel-concurrency';
import {
  run_with_teams_request_stats,
  TeamsRequestStats,
} from '@/services/backup/teams-request-stats';
import { normalize_team_id } from '@/services/shared/team-id';
import { assert_tenant_guid } from '@/services/shared/tenant-id';
import { append_all } from '@wisecom/atlas-core/utils/append-all';

/** Per-run settings the team backup threads through its steps. */
interface RunSettings {
  readonly stats: TeamsRequestStats;
  readonly concurrency: number;
  /** The tenant context without the run's Object Lock, for checkpoint writes. */
  readonly checkpoint_ctx?: TenantContext | undefined;
  /** Damaged newer indexes the baseline skipped, filled once it loads, for the failure path. */
  readonly unreadable_keys: string[];
  /** The retention the run applied, recorded on the index it writes. */
  readonly object_lock?: ManifestObjectLockPolicy | undefined;
}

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
            run_stopping_on_graph_outage(options.abort_signal, () =>
              run_with_teams_request_stats(settings.stats, () =>
                this.run_backup(retention.ctx, lease, tenant_id, normalized_team_id, options, {
                  ...settings,
                  // Checkpoints are short-lived and rewritten every page: never put them under the run's lock.
                  checkpoint_ctx: tenant_ctx,
                  object_lock: retention.object_lock,
                }),
              ),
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

  private async run_backup(
    ctx: TenantContext,
    lease: HeldOwnerLease,
    tenant_id: string,
    team_id: string,
    options: TeamsBackupOptions,
    settings: RunSettings,
  ): Promise<TeamsBackupResult> {
    const started = Date.now();
    const backup_at = new Date();
    const team = await this._connector.get_team(tenant_id, team_id);
    const members = await this._connector.list_team_members(tenant_id, team_id);
    const all_channels = await this._connector.list_channels(tenant_id, team_id);
    const team_tenant = typeof team.tenantId === 'string' ? team.tenantId : tenant_id;
    const { owned, warnings: ownership_warnings } = split_owned_channels(all_channels, team_tenant);
    const baseline = await load_team_baseline(
      ctx,
      { indexes: this._indexes, cursors: this._cursors },
      team_id,
      owned.map((channel) => channel.id),
    );
    append_all(settings.unreadable_keys, baseline.unreadable_keys);
    const unlisted = await probe_unlisted_channels(
      { connector: this._connector, tenant_id, team_id },
      baseline.previous,
      all_channels,
    );
    emit_backup_progress(options, 'processing', 0);
    const roots_applied = new Map<string, number>();
    const scope: BackupRunScope = {
      ctx,
      connector: this._connector,
      tenant_id,
      team_id,
      backup_at: backup_at.toISOString(),
      counters: create_backup_counters(),
      checkpoints: this._checkpoints,
      checkpoint_ctx: settings.checkpoint_ctx,
      lease,
      progress: {
        roots_applied: (channel_id, count) => {
          roots_applied.set(channel_id, (roots_applied.get(channel_id) ?? 0) + count);
        },
      },
      should_interrupt: () =>
        options.should_interrupt?.() === true || options.abort_signal?.aborted === true,
      force_full: options.force_full === true,
    };
    const state = await process_channels(scope, owned, {
      baseline,
      shards: this._shards,
      options,
      concurrency: settings.concurrency,
    });
    state.interrupted = state.interrupted || scope.should_interrupt();
    append_all(state.warnings, baseline.warnings);
    append_all(state.errors, missing_channel_errors(options.channel_id, all_channels, team_id));
    append_all(state.errors, all_channels_foreign_errors(all_channels, owned, team_id));
    append_all(state.errors, unlisted.errors);
    // A channel that lost the lease mid-read was recorded as a failed channel; this stops the run.
    lease.assert_held();
    const saves = await save_channel_shards(ctx, this._shards, state.results);
    const channels = merge_channel_entries({
      channels: all_channels,
      processed: new Map(saves.map((save) => [save.channel_id, save.entry])),
      previous: baseline.previous?.channels,
      unlisted_present_ids: unlisted.present_ids,
      backup_at: backup_at.toISOString(),
    });
    emit_backup_progress(options, 'finalizing', state.attempted);
    const persisted = await persist_team_snapshot(
      ctx,
      {
        indexes: this._indexes,
        cursors: this._cursors,
        checkpoints: this._checkpoints,
        checkpoint_ctx: settings.checkpoint_ctx,
        lease,
      },
      {
        tenant_id,
        team_id,
        team_display_name: options.team_display_name ?? team.displayName,
        backup_at,
        team,
        members,
        channels,
        incomplete_channel_ids: merge_incomplete_channel_ids(
          all_channels,
          state.records,
          baseline.previous?.incomplete_channel_ids,
          unlisted.present_ids,
        ),
        previous: baseline.previous,
        saves,
        object_lock: settings.object_lock,
      },
    );
    finish_operation_progress(
      options,
      'backup',
      'teams',
      state.attempted,
      state.attempted,
      state.interrupted,
    );
    const failed_roots = pending_failed_roots(owned, state.results, baseline);
    const elapsed_ms = Date.now() - started;
    const report: RunReport = {
      elapsed_ms,
      channels: build_channel_run_reports(
        select_channels(owned, options.channel_id),
        state,
        roots_applied,
      ),
      requests: settings.stats.snapshot(elapsed_ms),
      ...(baseline.unreadable_keys.length > 0 ? { unreadable_keys: baseline.unreadable_keys } : {}),
    };
    return {
      team_id,
      snapshot: persisted.index,
      interrupted: state.interrupted,
      summary: summarize_run(
        scope,
        { state, failed_roots, ownership_warnings, persisted, saves },
        report,
      ),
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

/** Reports a requested channel id that the team does not list. */
function missing_channel_errors(
  channel_id: string | undefined,
  channels: TeamsGraphResource[],
  team_id: string,
): string[] {
  if (channel_id === undefined || channels.some((c) => c.id === channel_id)) {
    return [];
  }
  return [`Channel ${channel_id} is not in team ${team_id}`];
}
