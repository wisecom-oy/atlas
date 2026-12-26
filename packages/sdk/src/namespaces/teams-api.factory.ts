import type { Container } from 'inversify';
import type {
  TeamsApi,
  TeamsBackupUseCase,
  TeamsVerificationUseCase,
  TeamsCatalogUseCase,
  TeamsStatusUseCase,
  TeamsDeletionUseCase,
  TeamsSaveUseCase,
  QuarantineUseCase,
  ReferencedContentUseCase,
  SnapshotPruneUseCase,
} from '@wisecom/atlas-types';
import {
  TEAMS_BACKUP_USE_CASE_TOKEN,
  TEAMS_VERIFICATION_USE_CASE_TOKEN,
  TEAMS_CATALOG_USE_CASE_TOKEN,
  TEAMS_STATUS_USE_CASE_TOKEN,
  TEAMS_DELETION_USE_CASE_TOKEN,
  TEAMS_SAVE_USE_CASE_TOKEN,
  TEAMS_QUARANTINE_USE_CASE_TOKEN,
  TEAMS_REFERENCED_CONTENT_USE_CASE_TOKEN,
  TEAMS_SNAPSHOT_PRUNE_USE_CASE_TOKEN,
} from '@wisecom/atlas-types';
import { with_camelized_outage_result } from '@/rejection-results/outage-partial-result';
import { with_camelized_partial_result } from '@/rejection-results/partial-listing';
import { camelize, camelize_in_place } from '@wisecom/atlas-types/public/case-convert';
import { run_with_cost_tracking } from '@wisecom/atlas-core/services/shared/graph-traffic/graph-request-context';
import {
  adapt_operation_options,
  adapt_required_operation_options,
} from '@/operation-inputs/operation-options';
import { adapt_prune_options } from '@/operation-inputs/snapshot-prune-options';
import { build_quarantine_api } from '@/namespaces/quarantine-api';
import { build_referenced_content_api } from '@/namespaces/referenced-content-api';

/** What the TeamsApi capability builders read: the tenant and its Teams use cases. */
interface TeamsApiScope {
  readonly tenant_id: string;
  readonly backup: TeamsBackupUseCase;
  readonly verification: TeamsVerificationUseCase;
  readonly catalog: TeamsCatalogUseCase;
  readonly status: TeamsStatusUseCase;
  readonly deletion: TeamsDeletionUseCase;
  readonly save: TeamsSaveUseCase;
  readonly quarantine: QuarantineUseCase;
  readonly prune: SnapshotPruneUseCase;
  readonly referenced_content: ReferencedContentUseCase;
}

/** Builds the TeamsApi sub-namespace from the DI container. */
export function create_teams_api(tenant_id: string, container: Container): TeamsApi {
  const scope = resolve_teams_api_scope(tenant_id, container);
  return {
    ...build_teams_backup_api(scope),
    ...build_teams_save_api(scope),
    ...build_teams_catalog_api(scope),
    ...build_teams_deletion_api(scope),
    ...build_teams_status_api(scope),
    ...build_quarantine_api(scope),
    ...build_referenced_content_api(scope, 'teams'),
  };
}

/** Resolves the Teams use cases from the container. */
function resolve_teams_api_scope(tenant_id: string, container: Container): TeamsApiScope {
  return {
    tenant_id,
    backup: container.get<TeamsBackupUseCase>(TEAMS_BACKUP_USE_CASE_TOKEN),
    verification: container.get<TeamsVerificationUseCase>(TEAMS_VERIFICATION_USE_CASE_TOKEN),
    catalog: container.get<TeamsCatalogUseCase>(TEAMS_CATALOG_USE_CASE_TOKEN),
    status: container.get<TeamsStatusUseCase>(TEAMS_STATUS_USE_CASE_TOKEN),
    deletion: container.get<TeamsDeletionUseCase>(TEAMS_DELETION_USE_CASE_TOKEN),
    save: container.get<TeamsSaveUseCase>(TEAMS_SAVE_USE_CASE_TOKEN),
    quarantine: container.get<QuarantineUseCase>(TEAMS_QUARANTINE_USE_CASE_TOKEN),
    prune: container.get<SnapshotPruneUseCase>(TEAMS_SNAPSHOT_PRUNE_USE_CASE_TOKEN),
    referenced_content: container.get<ReferencedContentUseCase>(
      TEAMS_REFERENCED_CONTENT_USE_CASE_TOKEN,
    ),
  };
}

/** Builds the TeamsApi backup methods: `backup` and `verify`. */
function build_teams_backup_api(scope: TeamsApiScope): Pick<TeamsApi, 'backup' | 'verify'> {
  const { tenant_id, backup, verification } = scope;
  return {
    async backup(team_id, options) {
      // Tracked like Outlook: the cost covers every Graph call the backup made, graphCost included.
      const [result, cost_result] = await with_camelized_outage_result(() =>
        run_with_cost_tracking(() =>
          backup.backup_team(tenant_id, team_id, adapt_operation_options(options)),
        ),
      );
      return camelize({ ...result, graph_cost: cost_result });
    },
    async verify(team_id, snapshot_id, options) {
      return camelize(
        await verification.verify_teams_snapshot(
          tenant_id,
          team_id,
          snapshot_id,
          adapt_operation_options(options),
        ),
      );
    },
  };
}

/** Builds the TeamsApi `save` method, which exports a snapshot to an archive. */
function build_teams_save_api(scope: TeamsApiScope): Pick<TeamsApi, 'save'> {
  const { tenant_id, save } = scope;
  return {
    async save(team_id, options) {
      return camelize(
        await save.save_snapshot(
          tenant_id,
          team_id,
          adapt_required_operation_options(options, 'teams.save()'),
        ),
      );
    },
  };
}

/** Builds the TeamsApi catalog methods, which list teams and read stored snapshots. */
function build_teams_catalog_api(
  scope: TeamsApiScope,
): Pick<
  TeamsApi,
  'listTeams' | 'listSnapshots' | 'getSnapshot' | 'readChannel' | 'readHostedContent'
> {
  const { tenant_id, catalog } = scope;
  return {
    async listTeams() {
      return catalog.list_teams(tenant_id);
    },
    async listSnapshots(team_id) {
      return camelize_in_place(await catalog.list_teams_snapshots(tenant_id, team_id));
    },
    async getSnapshot(team_id, snapshot_id) {
      return camelize(await catalog.get_teams_snapshot(tenant_id, team_id, snapshot_id));
    },
    async readChannel(team_id, snapshot_id, channel_id, options) {
      return camelize(
        await with_camelized_partial_result(() =>
          catalog.read_channel_page(tenant_id, team_id, snapshot_id, channel_id, {
            cursor: options?.cursor,
            limit: options?.limit,
          }),
        ),
      );
    },
    async readHostedContent(team_id, snapshot_id, channel_id, message_id, hosted_content_id) {
      return camelize(
        await catalog.read_hosted_content(
          tenant_id,
          team_id,
          snapshot_id,
          channel_id,
          message_id,
          hosted_content_id,
        ),
      );
    },
  };
}

/** Builds the TeamsApi deletion methods: `delete` and `pruneSnapshots`. */
function build_teams_deletion_api(
  scope: TeamsApiScope,
): Pick<TeamsApi, 'delete' | 'pruneSnapshots'> {
  const { tenant_id, deletion, prune } = scope;
  return {
    async delete(team_id, snapshot_id) {
      return camelize(
        snapshot_id === undefined
          ? await deletion.delete_team_data(tenant_id, team_id)
          : await deletion.delete_snapshot(tenant_id, team_id, snapshot_id),
      );
    },
    async pruneSnapshots(team_id, options) {
      const adapted = adapt_prune_options(options, 'teams.pruneSnapshots');
      return camelize(await prune.prune_snapshots(tenant_id, team_id, adapted));
    },
  };
}

/** Builds the TeamsApi `status` method: the last backup run recorded for each team. */
function build_teams_status_api(scope: TeamsApiScope): Pick<TeamsApi, 'status'> {
  const { tenant_id, status } = scope;
  return {
    async status() {
      return camelize(await status.check_teams_status(tenant_id));
    },
  };
}
