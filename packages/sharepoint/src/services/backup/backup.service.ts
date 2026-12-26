// Deliberately not shared with the OneDrive copy (#306): 306 differing lines of 604. SharePoint
// walks a site tree, then libraries within it; OneDrive enumerates an owner's drives and
// carries a folder scope and a per-drive delta cursor. Unifying them means a parameter per
// branch, which is the shape that made the copies hard to change.
import { normalize_owner_id } from '@wisecom/atlas-core/services/shared/identifier-normalization';
import { availability_probe_of } from '@wisecom/atlas-core/services/shared/graph-traffic/graph-item-attribution';
import { run_cancellable_backup } from '@wisecom/atlas-core/services/shared/run-lifecycle/cancellable-run';
import {
  begin_operation_progress,
  emit_operation_progress,
} from '@wisecom/atlas-core/services/shared/run-lifecycle/operation-progress';
import { inject, injectable } from 'inversify';
import type {
  HeldOwnerLease,
  OwnerLeasePort,
  SharePointBackupOptions,
  SharePointBackupResult,
  SharePointBackupUseCase,
  SharePointSiteConnector,
  SharePointDeltaCursorRepository,
  SharePointFileVersionIndexRepository,
  SharePointManifestRepository,
  TenantContextFactory,
} from '@wisecom/atlas-types';
import {
  OWNER_LEASE_TOKEN,
  SHAREPOINT_CONNECTOR_TOKEN,
  SHAREPOINT_DELTA_CURSOR_REPOSITORY_TOKEN,
  SHAREPOINT_FILE_VERSION_INDEX_REPOSITORY_TOKEN,
  SHAREPOINT_MANIFEST_REPOSITORY_TOKEN,
  TENANT_CONTEXT_FACTORY_TOKEN,
} from '@wisecom/atlas-types';
import { interrupted_before_scan } from '@/services/backup/interrupted-scan-result';
import {
  list_scan_targets,
  open_backup_run,
  resolve_backup_resume,
  type SiteBackupPorts,
} from '@/services/backup/backup-run-start';
import { scan_backup_run } from '@/services/backup/backup-run-scan';
import { commit_backup_run, resolve_run_cursor } from '@/services/backup/backup-run-commit';
import { extend_run_retention } from '@/services/backup/backup-run-retention';
import { report_backup_outcome, summarize_run_figures } from '@/services/backup/backup-run-report';

@injectable()
export class SharePointBackupService implements SharePointBackupUseCase {
  constructor(
    @inject(TENANT_CONTEXT_FACTORY_TOKEN) private readonly _tenant_factory: TenantContextFactory,
    @inject(SHAREPOINT_CONNECTOR_TOKEN) private readonly _connector: SharePointSiteConnector,
    @inject(SHAREPOINT_MANIFEST_REPOSITORY_TOKEN)
    private readonly _manifests: SharePointManifestRepository,
    @inject(SHAREPOINT_FILE_VERSION_INDEX_REPOSITORY_TOKEN)
    private readonly _file_indexes: SharePointFileVersionIndexRepository,
    @inject(SHAREPOINT_DELTA_CURSOR_REPOSITORY_TOKEN)
    private readonly _cursors: SharePointDeltaCursorRepository,
    @inject(OWNER_LEASE_TOKEN) private readonly _leases: OwnerLeasePort,
  ) {}

  /**
   * Backs up changed SharePoint files and creates a snapshot only when data changed.
   *
   * The run's abort signal is published to every Graph call inside it, so cancelling also ends a
   * Graph retry or throttle wait rather than only the next file (issue #673).
   *
   * The run holds the site's lease from before it reads the cursor until it ends.
   *
   * @throws OwnerBusyError when another operation holds the site's backup.
   * @throws GraphUnavailableError or ThrottledError once a Graph call has spent its retry budget.
   *   The run starts no further Graph calls, commits what it finished, then rejects (issue #881).
   */
  async backup_site(
    tenant_id: string,
    site_id: string,
    options: SharePointBackupOptions = {},
  ): Promise<SharePointBackupResult> {
    site_id = normalize_owner_id(site_id);
    const cancelled = (): SharePointBackupResult => interrupted_before_scan(site_id, options);
    if (begin_operation_progress(options, 'backup', 'sharepoint')) return cancelled();
    return run_cancellable_backup(
      options,
      () => this.run_backup(tenant_id, site_id, options),
      cancelled,
      availability_probe_of(this._connector, { tenant_id, owner_id: site_id }),
    );
  }

  /**
   * Runs one backup under the site's lease: resolve where it resumes, open the run, scan, build the
   * cursor and figures, commit, then report. The lease and the tenant context are released however
   * the run ends.
   */
  private async run_backup(
    tenant_id: string,
    site_id: string,
    options: SharePointBackupOptions,
  ): Promise<SharePointBackupResult> {
    const tenant_ctx = await this._tenant_factory.create(tenant_id);
    let lease: HeldOwnerLease | undefined;
    try {
      // Taken before the cursor is read, released in the `finally` below (issue #623).
      lease = await this._leases.acquire(tenant_ctx, {
        workload: 'sharepoint',
        owner_id: site_id,
        operation: 'backup',
      });
      const ports = this.backup_ports();
      const start = await resolve_backup_resume(ports, tenant_ctx, lease, site_id, options);
      const libraries = await list_scan_targets(ports.connector, tenant_id, site_id);
      emit_operation_progress(options, {
        operation: 'backup',
        workload: 'sharepoint',
        phase: 'processing',
        processed: 0,
      });
      const opened = await open_backup_run(ports, { tenant_id, site_id, options }, start);
      const scan = await scan_backup_run(ports.manifests, opened.run, libraries, start);
      const cursor = await resolve_run_cursor(opened, scan.result, start);
      const figures = summarize_run_figures(
        scan.result,
        start.resume.outlived_warning,
        scan.linked.warning,
      );
      const { link } = scan.linked;
      const commit = { opened, start, scan: scan.result, link, cursor, figures };
      const committed = await commit_backup_run(ports, lease, commit);
      const result = await extend_run_retention(ports, lease, start, options, committed);
      return report_backup_outcome(options, start, scan, result);
    } finally {
      await lease?.release();
      tenant_ctx.destroy();
    }
  }

  /** The ports a run reads from and commits through. */
  private backup_ports(): SiteBackupPorts {
    return {
      connector: this._connector,
      manifests: this._manifests,
      file_indexes: this._file_indexes,
      cursors: this._cursors,
    };
  }
}
