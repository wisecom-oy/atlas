import type { Container } from 'inversify';
import { Box } from 'ink';
import { logger } from '@wisecom/atlas-core';
import { is_graph_outage } from '@wisecom/atlas-core/services/shared/graph-traffic/graph-outage-latch';
import { find_storage_full_error } from '@wisecom/atlas-core/services/shared/error-classification/storage-full';
import type {
  TeamsBackupOptions,
  TeamsBackupResult,
  TeamsBackupSummary,
  TeamsBackupUseCase,
  TeamsCatalogUseCase,
} from '@wisecom/atlas-types';
import {
  attached_unreadable_keys,
  AuthError,
  StorageFullError,
  TEAMS_BACKUP_USE_CASE_TOKEN,
  TEAMS_CATALOG_USE_CASE_TOKEN,
} from '@wisecom/atlas-types';
import { assert_tenant_guid, resolve_channel_concurrency } from '@wisecom/atlas-teams';
import { build_object_lock_request } from '@/command-object-lock';
import { EXIT_PARTIAL, report_run_outcome } from '@/command-run-outcome';
import { report_unreadable_keys, report_unsupported_keys } from '@/command-unreadable-objects';
import { install_interrupt_gate } from '@/adapters/interrupt-gate';
import {
  assert_channel_scope,
  resolve_team_ids_under_gate,
} from '@/commands/teams/backup-team-selection';
import { release_throttle_cooldowns_if_cancelled } from '@/adapters/throttle-cooldown-release';
import { resolve_tenant_id } from '@/commands/sharepoint/command.handlers';
import { banner_title } from '@/ui/banner-title';
import { Banner } from '@/ui/components/banner';
import { DataTable, type TableColumn } from '@/ui/components/data-table';
import { KeyValueList } from '@/ui/components/key-value-list';
import { ResultSummary, type SummaryEntry } from '@/ui/components/result-summary';
import { render_static_view } from '@/ui/render';

export interface TeamsTenantOptions {
  tenant?: string;
}

export interface TeamsBackupCommandOptions extends TeamsTenantOptions {
  team?: string[];
  all?: boolean;
  channel?: string;
  full?: boolean;
  concurrency?: string;
  retentionDays?: string;
  lockMode?: string;
}

export interface TeamsListSnapshotsOptions extends TeamsTenantOptions {
  team: string;
}

interface TeamRow {
  team_id: string;
  display_name: string;
}

const team_columns: TableColumn<TeamRow>[] = [
  { key: 'team_id', header: 'Team ID' },
  { key: 'display_name', header: 'Name' },
];

interface SnapshotRow {
  snapshot_id: string;
  created_at: string;
  channels: string;
  threads: string;
  size_bytes: string;
  coverage: string;
}

const snapshot_columns: TableColumn<SnapshotRow>[] = [
  { key: 'snapshot_id', header: 'Snapshot ID' },
  { key: 'created_at', header: 'Created' },
  { key: 'channels', header: 'Channels', align: 'right' },
  { key: 'threads', header: 'Threads', align: 'right' },
  { key: 'size_bytes', header: 'Bytes', align: 'right' },
  { key: 'coverage', header: 'Coverage' },
];

/** Lists every team the tenant exposes through Graph. */
export async function execute_teams_list_teams(
  container: Container,
  options: TeamsTenantOptions,
): Promise<void> {
  const tenant_id = resolve_tenant_id(container, options);
  const catalog = container.get<TeamsCatalogUseCase>(TEAMS_CATALOG_USE_CASE_TOKEN);
  const teams = await catalog.list_teams(tenant_id);

  await render_static_view(<Banner title={banner_title('teams', 'List')} />);
  if (teams.length === 0) {
    logger.info('No teams found.');
    return;
  }

  const rows: TeamRow[] = teams.map((team) => ({
    team_id: team.id,
    display_name: team.displayName ?? '',
  }));
  await render_static_view(<DataTable columns={team_columns} rows={rows} />);
  logger.info(`\n${teams.length} team(s) found.`);
}

/** Lists the backed-up snapshots for one team, newest data first as the catalog returns them. */
export async function execute_teams_list_snapshots(
  container: Container,
  options: TeamsListSnapshotsOptions,
): Promise<void> {
  const tenant_id = resolve_tenant_id(container, options);
  const catalog = container.get<TeamsCatalogUseCase>(TEAMS_CATALOG_USE_CASE_TOKEN);
  const listing = await catalog.list_teams_snapshots(tenant_id, options.team);

  await render_static_view(<Banner title={banner_title('teams', 'Snapshots')} />);
  report_unreadable_keys(listing.unreadable_keys);
  report_unsupported_keys(listing.unsupported_keys);
  if (listing.indexes.length === 0) {
    logger.info('No snapshots found.');
    return;
  }

  const rows: SnapshotRow[] = listing.indexes.map((snapshot) => ({
    snapshot_id: snapshot.snapshot_id,
    created_at: snapshot.created_at.toISOString(),
    channels: String(snapshot.channels.length),
    threads: String(snapshot.totals.thread_count),
    size_bytes: String(snapshot.totals.size_bytes),
    coverage: snapshot.incomplete_channel_ids?.length ? 'Incomplete' : '',
  }));
  await render_static_view(<DataTable columns={snapshot_columns} rows={rows} />);
}

/** Backs up the requested teams in turn, stopping early on Ctrl+C. */
export async function execute_teams_backup(
  container: Container,
  options: TeamsBackupCommandOptions,
): Promise<void> {
  const tenant_id = resolve_tenant_id(container, options);
  // Built before any Graph call: invalid Object Lock flags must fail without a network call.
  const object_lock_request = build_object_lock_request(options);
  assert_channel_scope(options);
  // Checked once here, so a bad value fails the command instead of every team in turn.
  const concurrency = resolve_channel_concurrency(
    options.concurrency === undefined ? undefined : Number(options.concurrency),
  );
  // Before `--all` lists the tenant's teams, so a domain fails without a Graph call (#723).
  assert_tenant_guid(tenant_id);

  const backup = container.get<TeamsBackupUseCase>(TEAMS_BACKUP_USE_CASE_TOKEN);
  // Installed before `--all` lists the teams, so a first Ctrl+C there is a soft stop too (#876).
  const gate = install_interrupt_gate(
    "Stopping after the current thread; threads already stored are kept and the interrupted channel's delta link is not advanced",
  );
  let run: TeamsBackupRun | undefined;
  try {
    const team_ids = await resolve_team_ids_under_gate(container, tenant_id, options, gate);
    if (team_ids !== undefined) {
      await render_static_view(<Banner title={banner_title('teams', 'Backup')} />);
      if (team_ids.length > 1) {
        logger.info(`Backing up ${team_ids.length} team(s)`);
      }
      run = await run_team_backups(
        backup,
        tenant_id,
        team_ids,
        {
          force_full: options.full ?? false,
          channel_id: options.channel,
          concurrency,
          object_lock_request,
          should_interrupt: gate.should_interrupt,
          abort_signal: gate.abort_signal,
        },
        report_team_backup,
      );
    }
  } finally {
    gate.dispose();
  }

  await release_throttle_cooldowns_if_cancelled(container, gate.abort_signal);
  if (run === undefined) {
    report_run_outcome({ errors: [], warnings: [], interrupted: true }, 'team');
    return;
  }

  report_run_outcome(
    { errors: run.failed_teams, warnings: [], interrupted: run.interrupted },
    'team',
  );
  if (run.fatal) throw run.fatal;

  // Per-channel reporting already listed the errors and set the partial-run exit code, and each
  // team's damaged indexes were named with exit 9 unless a failure had already chosen a code.
  const healthy = run.failed_teams.length === 0 && run.all_healthy;
  if (healthy && !run.found_unreadable) {
    logger.success('Status: HEALTHY');
    return;
  }

  logger.error('Status: UNHEALTHY');
  // A ledger-only run has no error entry, so the verdict sets the exit code itself. A run whose
  // only finding is a damaged index keeps exit 9, so a script can tell storage from Graph.
  if (!healthy) process.exitCode = EXIT_PARTIAL;
}

/** Outcome of backing up a list of teams in turn. Each team's full result is reported, not kept. */
interface TeamsBackupRun {
  all_healthy: boolean;
  interrupted: boolean;
  /** True when any team skipped a snapshot index it could not read. */
  found_unreadable: boolean;
  failed_teams: string[];
  fatal?: Error;
}

/**
 * Backs up each team in turn and hands each result to `report` as it finishes. A failing team is
 * recorded and the rest still run. A single-team run, an auth failure, or a Graph outage (an
 * exhausted retry budget) stops the run and is rethrown after reporting: with `--all`, each later
 * team would otherwise spend its own budget on the same outage (issue #881). Ctrl+C aborting the
 * team in flight stops the run without recording the cancelled team as failed.
 */
async function run_team_backups(
  backup: TeamsBackupUseCase,
  tenant_id: string,
  team_ids: string[],
  base_options: TeamsBackupOptions,
  report: (result: TeamsBackupResult) => Promise<void>,
): Promise<TeamsBackupRun> {
  const run: TeamsBackupRun = {
    all_healthy: true,
    interrupted: false,
    found_unreadable: false,
    failed_teams: [],
  };
  for (const [index, team_id] of team_ids.entries()) {
    try {
      const result = await backup.backup_team(tenant_id, team_id, base_options);
      await report(result);
      run.all_healthy = run.all_healthy && result.summary.healthy;
      run.found_unreadable ||= (result.summary.unreadable_keys?.length ?? 0) > 0;
      if (result.interrupted || base_options.should_interrupt?.()) break;
    } catch (thrown) {
      record_team_failure(run, thrown, { team_ids, index, signal: base_options.abort_signal });
      if (run.fatal || run.interrupted) break;
    }
  }
  return run;
}

function record_team_failure(
  run: TeamsBackupRun,
  thrown: unknown,
  attempt: { team_ids: readonly string[]; index: number; signal?: AbortSignal | undefined },
): void {
  // An index report can set exit 9. The command's fatal failure takes precedence afterwards.
  const unreadable_keys = attached_unreadable_keys(thrown);
  report_unreadable_keys(unreadable_keys);
  run.found_unreadable ||= unreadable_keys.length > 0;

  const capacity = find_storage_full_error(thrown);
  if (capacity) {
    run.fatal = new StorageFullError({
      cause: capacity,
      unattempted_owners: attempt.team_ids.slice(attempt.index + 1),
    });
    return;
  }
  if (attempt.signal?.aborted) {
    run.all_healthy = false;
    run.interrupted = true;
    return;
  }
  const error = thrown instanceof Error ? thrown : new Error(String(thrown));
  if (attempt.team_ids.length === 1 || error instanceof AuthError || is_graph_outage(error)) {
    run.fatal = error;
    return;
  }
  run.failed_teams.push(`${attempt.team_ids[attempt.index]}: ${error.message}`);
}

/** Renders the per-team section of a backup run. */
async function report_team_backup(result: TeamsBackupResult): Promise<void> {
  await render_static_view(
    <Box flexDirection="column">
      <KeyValueList
        items={[
          { label: 'Team', value: result.team_id },
          { label: 'Channels scanned', value: String(result.summary.channels_scanned) },
        ]}
      />
    </Box>,
  );
  log_run_detail(result.summary);

  const repaired_count = result.summary.repaired_shard_keys?.length ?? 0;
  if (result.snapshot) {
    logger.success(`Snapshot ${result.snapshot.snapshot_id} created`);
    const counters: SummaryEntry[] = [
      { label: 'changed', value: result.summary.threads_changed, color: 'cyan' },
      { label: 'stored', value: result.summary.messages_stored, color: 'green' },
      { label: 'dedup', value: result.summary.messages_deduplicated, color: 'yellow' },
      { label: 'hosted', value: result.summary.hosted_content_stored, color: 'green' },
    ];
    if (result.summary.threads_deleted > 0) {
      counters.push({ label: 'deleted', value: result.summary.threads_deleted, color: 'red' });
    }
    await render_static_view(<ResultSummary entries={counters} />);
  } else if (result.summary.healthy && result.summary.no_snapshot_reason === 'no_content') {
    logger.warn('No Teams messages found. Nothing was backed up and no snapshot exists.');
  } else if (result.summary.healthy && repaired_count > 0) {
    // A --full run that rewrote a damaged shard at its own key changed storage, not the index.
    logger.info(
      `Repaired ${repaired_count} unreadable channel shard(s) in place; no new snapshot needed.`,
    );
  } else if (result.summary.healthy) {
    // Unhealthy runs report their failure through the run outcome, not as "no changes".
    logger.info('No Teams changes detected. Snapshot skipped.');
  }

  report_run_outcome(
    {
      errors: result.summary.errors,
      warnings: result.summary.warnings,
      interrupted: result.interrupted,
    },
    'channel',
  );
  report_unreadable_keys(result.summary.unreadable_keys);
}

/** Lists each channel the run selected, then the request counts per Graph limit class. */
function log_run_detail(summary: TeamsBackupSummary): void {
  for (const channel of summary.channels) {
    const mode = channel.read_mode === undefined ? '' : ` ${channel.read_mode} read,`;
    const label = `  ${channel.channel_id}: ${channel.outcome},${mode}`;
    logger.info(`${label} ${channel.roots_applied} root(s)`);
  }
  const { messages, default: other } = summary.requests;
  for (const [label, report] of [
    ['messages', messages],
    ['default', other],
  ] as const) {
    logger.info(
      `Requests (${label}): ${report.requests} at ${report.achieved_rps.toFixed(1)}/s, ` +
        `throttled ${report.throttled}`,
    );
  }
}
