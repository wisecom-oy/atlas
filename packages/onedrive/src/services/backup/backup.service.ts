// Deliberately not shared with the SharePoint copy (#306): 306 differing lines of 604. OneDrive
// enumerates an owner's drives and carries a folder scope and a per-drive delta cursor;
// SharePoint walks a site tree, then libraries within it, and has no folder scope. Unifying
// them means a parameter per branch, which is the shape that made the copies hard to change.
import { normalize_owner_id } from '@wisecom/atlas-core/services/shared/identifier-normalization';
import { availability_probe_of } from '@wisecom/atlas-core/services/shared/graph-traffic/graph-item-attribution';
import { run_cancellable_backup } from '@wisecom/atlas-core/services/shared/run-lifecycle/cancellable-run';
import { begin_operation_progress } from '@wisecom/atlas-core/services/shared/run-lifecycle/operation-progress';
import { inject, injectable } from 'inversify';
import type {
  BackupProgressReporter,
  HeldOwnerLease,
  OneDriveBackupOptions,
  OneDriveBackupResult,
  OneDriveBackupUseCase,
  OneDriveConnector,
  OneDriveDeltaCursorRepository,
  OneDriveFileVersionIndexRepository,
  OneDriveManifestRepository,
  OwnerLeasePort,
  TenantContextFactory,
} from '@wisecom/atlas-types';
import {
  ONEDRIVE_CONNECTOR_TOKEN,
  ONEDRIVE_DELTA_CURSOR_REPOSITORY_TOKEN,
  ONEDRIVE_FILE_VERSION_INDEX_REPOSITORY_TOKEN,
  ONEDRIVE_MANIFEST_REPOSITORY_TOKEN,
  OWNER_LEASE_TOKEN,
  TENANT_CONTEXT_FACTORY_TOKEN,
} from '@wisecom/atlas-types';
import { interrupted_before_scan } from '@/services/backup/interrupted-scan-result';
import {
  list_scan_targets,
  open_backup_run,
  resolve_backup_resume,
  type DriveBackupPorts,
} from '@/services/backup/backup-run-start';
import { scan_backup_run } from '@/services/backup/backup-run-scan';
import { commit_backup_run, resolve_run_cursor } from '@/services/backup/backup-run-commit';
import { extend_run_retention } from '@/services/backup/backup-run-retention';
import { report_backup_outcome, summarize_run_figures } from '@/services/backup/backup-run-report';

@injectable()
export class OneDriveBackupService implements OneDriveBackupUseCase {
  constructor(
    @inject(TENANT_CONTEXT_FACTORY_TOKEN) private readonly _tenant_factory: TenantContextFactory,
    @inject(ONEDRIVE_CONNECTOR_TOKEN) private readonly _connector: OneDriveConnector,
    @inject(ONEDRIVE_MANIFEST_REPOSITORY_TOKEN)
    private readonly _manifests: OneDriveManifestRepository,
    @inject(ONEDRIVE_FILE_VERSION_INDEX_REPOSITORY_TOKEN)
    private readonly _file_indexes: OneDriveFileVersionIndexRepository,
    @inject(ONEDRIVE_DELTA_CURSOR_REPOSITORY_TOKEN)
    private readonly _cursors: OneDriveDeltaCursorRepository,
    @inject(OWNER_LEASE_TOKEN) private readonly _leases: OwnerLeasePort,
  ) {}

  /**
   * Backs up changed OneDrive files and creates a snapshot only when data changed.
   *
   * The run's abort signal is published to every Graph call inside it, so cancelling also ends a
   * Graph retry or throttle wait rather than only the next file (issue #673).
   *
   * The run holds the owner's OneDrive lease from before it reads the cursor until it ends.
   *
   * @throws OwnerBusyError when another operation holds the owner's OneDrive backup.
   * @throws GraphUnavailableError or ThrottledError once a Graph call has spent its retry budget.
   *   The run starts no further Graph calls, commits what it finished, then rejects (issue #881).
   */
  async backup_onedrive(
    tenant_id: string,
    owner_id: string,
    options: OneDriveBackupOptions = {},
  ): Promise<OneDriveBackupResult> {
    owner_id = normalize_owner_id(owner_id);
    const cancelled = (): OneDriveBackupResult => interrupted_before_scan(owner_id, options);
    if (begin_operation_progress(options, 'backup', 'onedrive')) return cancelled();
    return run_cancellable_backup(
      options,
      () => this.run_backup(tenant_id, owner_id, options),
      cancelled,
      availability_probe_of(this._connector, { tenant_id, owner_id }),
    );
  }

  /**
   * Runs one backup under the owner's lease: resolve where it resumes, open the run, scan, build the
   * cursor and figures, commit, then report. The lease, the progress display and the tenant context
   * are released however the run ends.
   */
  private async run_backup(
    tenant_id: string,
    owner_id: string,
    options: OneDriveBackupOptions,
  ): Promise<OneDriveBackupResult> {
    const tenant_ctx = await this._tenant_factory.create(tenant_id);
    let progress: BackupProgressReporter | undefined;
    let lease: HeldOwnerLease | undefined;
    try {
      // Taken before the cursor is read, released in the `finally` below (issue #623).
      lease = await this._leases.acquire(tenant_ctx, {
        workload: 'onedrive',
        owner_id: owner_id,
        operation: 'backup',
      });
      const ports = this.backup_ports();
      const start = await resolve_backup_resume(ports, tenant_ctx, lease, owner_id, options);
      const drives = await list_scan_targets(ports.connector, tenant_id, owner_id);
      progress = options.create_progress?.(
        drives.map((drive) => ({ name: drive.drive_name, total_items: 0 })),
      );
      const request = { tenant_id, owner_id, options, progress };
      const opened = await open_backup_run(ports, request, start);
      const scan = await scan_backup_run(ports.manifests, opened.run, drives, start);
      const cursor = await resolve_run_cursor(opened, scan.result, start);
      const figures = summarize_run_figures(
        scan.result,
        opened.run.version_stats,
        start.resume.outlived_warning,
        scan.linked.warning,
      );
      const { link } = scan.linked;
      const commit = { opened, start, scan: scan.result, link, cursor, figures };
      const committed = await commit_backup_run(ports, lease, commit, options);
      const result = await extend_run_retention(ports, lease, start, options, committed);
      return report_backup_outcome(options, start, scan, result);
    } finally {
      progress?.finish();
      await lease?.release();
      tenant_ctx.destroy();
    }
  }

  /** The ports a run reads from and commits through. */
  private backup_ports(): DriveBackupPorts {
    return {
      connector: this._connector,
      manifests: this._manifests,
      file_indexes: this._file_indexes,
      cursors: this._cursors,
    };
  }
}
