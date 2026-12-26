// Deliberately not shared with the OneDrive copy (#306): 194 differing lines of 496. The
// restore target differs in kind, a resolved site and library against an owner's drive, and
// so does the conflict handling around the restore root.
import { run_with_owner_lease_when_writable } from '@wisecom/atlas-core/services/lease/run-with-owner-lease';
import { normalize_owner_id } from '@wisecom/atlas-core/services/shared/identifier-normalization';
import {
  begin_operation_progress,
  finish_operation_progress,
} from '@wisecom/atlas-core/services/shared/run-lifecycle/operation-progress';
import { run_cancellable } from '@wisecom/atlas-core/services/shared/run-lifecycle/cancellable-run';
import { inject, injectable } from 'inversify';
import type {
  SharePointSiteConnector,
  SharePointManifestRepository,
  SharePointRestoreOptions,
  SharePointRestoreResult,
  SharePointRestoreUseCase,
  TenantContext,
  OwnerLeasePort,
  TenantContextFactory,
} from '@wisecom/atlas-types';
import {
  SHAREPOINT_CONNECTOR_TOKEN,
  SHAREPOINT_MANIFEST_REPOSITORY_TOKEN,
  OWNER_LEASE_TOKEN,
  TENANT_CONTEXT_FACTORY_TOKEN,
} from '@wisecom/atlas-types';
import { sharepoint_manifest_lookup } from '@/services/shared/manifest-lookup';
import { load_drive_chain_entries } from '@wisecom/atlas-drive/shared/snapshot-chain/manifest-chain';
import { select_restore_entries } from '@wisecom/atlas-drive/restore/restore-selection';
import { empty_restore_result, report_restore_outcome } from '@/services/restore/restore-result';
import { resolve_restore_target, start_restore_run } from '@/services/restore/restore-run';
import {
  restore_selected_files,
  restore_selected_metadata,
} from '@/services/restore/restore-entry-pass';

@injectable()
export class SharePointRestoreService implements SharePointRestoreUseCase {
  constructor(
    @inject(TENANT_CONTEXT_FACTORY_TOKEN) private readonly _tenant_factory: TenantContextFactory,
    @inject(SHAREPOINT_CONNECTOR_TOKEN) private readonly _connector: SharePointSiteConnector,
    @inject(SHAREPOINT_MANIFEST_REPOSITORY_TOKEN)
    private readonly _manifests: SharePointManifestRepository,
    @inject(OWNER_LEASE_TOKEN) private readonly _leases: OwnerLeasePort,
  ) {}

  /** Restores files from a snapshot back to the site's document libraries. */
  async restore_sharepoint(
    tenant_id: string,
    site_id: string,
    options: SharePointRestoreOptions,
  ): Promise<SharePointRestoreResult> {
    // Under the run's abort signal, so Ctrl+C also ends a Graph retry or throttle wait (#682).
    // A run cancelled before it could build its own result restored nothing.
    return run_cancellable(
      options,
      () => this.restore_snapshot_entries(tenant_id, normalize_owner_id(site_id), options),
      () => {
        finish_operation_progress(options, 'restore', 'sharepoint', 0, 0, true);
        return empty_restore_result(options.snapshot_id);
      },
    );
  }

  /** Restores every selected snapshot entry, stopping at an interrupt. */
  private async restore_snapshot_entries(
    tenant_id: string,
    site_id: string,
    options: SharePointRestoreOptions,
  ): Promise<SharePointRestoreResult> {
    if (begin_operation_progress(options, 'restore', 'sharepoint')) {
      finish_operation_progress(options, 'restore', 'sharepoint', 0, 0);
      return empty_restore_result(options.snapshot_id);
    }
    const tenant_ctx = await this._tenant_factory.create_readonly(tenant_id);
    try {
      const scope = { workload: 'sharepoint', owner_id: site_id, operation: 'restore' } as const;
      return await run_with_owner_lease_when_writable(this._leases, tenant_ctx, scope, (ctx) =>
        this.restore_leased_entries(ctx, tenant_id, site_id, options),
      );
    } finally {
      tenant_ctx.destroy();
    }
  }

  /**
   * Restores the selected entries while holding the site's lease: select from the snapshot chain,
   * resolve the target, start the run, restore the files and then the folders, and report.
   */
  private async restore_leased_entries(
    ctx: TenantContext,
    tenant_id: string,
    site_id: string,
    options: SharePointRestoreOptions,
  ): Promise<SharePointRestoreResult> {
    const chain = await load_drive_chain_entries(
      sharepoint_manifest_lookup(this._manifests),
      ctx,
      site_id,
      options.snapshot_id,
      options,
    );
    // Before the library listing, so a file filter that matches nothing fails without a Graph call.
    const selection = select_restore_entries(chain.entries, options.file_filter, options.rename_to);
    const source = { connector: this._connector, ctx, tenant_id, site_id, options };
    const target = await resolve_restore_target(source, selection, chain.entries);
    const run = start_restore_run(source, selection, target);
    const counts = await restore_selected_files(run);
    const files_done = counts.files_restored + counts.files_skipped === selection.files.length;
    const metadata_interrupted = await restore_selected_metadata(run, files_done);
    const stopped_early = !files_done || metadata_interrupted;
    const result = report_restore_outcome(run, counts, stopped_early, chain.unreadable_keys);
    return { ...result, ...chain.chain_report };
  }
}
