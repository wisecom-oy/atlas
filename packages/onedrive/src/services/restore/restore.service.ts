// Deliberately not shared with the SharePoint copy (#306): 194 differing lines of 496. The
// restore target differs in kind, an owner's drive against a resolved site and library, and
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
  OneDriveConnector,
  OneDriveManifestRepository,
  OneDriveRestoreOptions,
  OneDriveRestoreResult,
  OneDriveRestoreUseCase,
  TenantContext,
  OwnerLeasePort,
  TenantContextFactory,
} from '@wisecom/atlas-types';
import {
  ONEDRIVE_CONNECTOR_TOKEN,
  ONEDRIVE_MANIFEST_REPOSITORY_TOKEN,
  OWNER_LEASE_TOKEN,
  TENANT_CONTEXT_FACTORY_TOKEN,
} from '@wisecom/atlas-types';
import { onedrive_manifest_lookup } from '@/services/shared/manifest-lookup';
import { load_drive_chain_entries } from '@wisecom/atlas-drive/shared/snapshot-chain/manifest-chain';
import { select_restore_entries } from '@wisecom/atlas-drive/restore/restore-selection';
import { empty_restore_result, report_restore_outcome } from '@/services/restore/restore-result';
import { resolve_restore_target, start_restore_run } from '@/services/restore/restore-run';
import {
  restore_selected_files,
  restore_selected_metadata,
} from '@/services/restore/restore-entry-pass';

@injectable()
export class OneDriveRestoreService implements OneDriveRestoreUseCase {
  constructor(
    @inject(TENANT_CONTEXT_FACTORY_TOKEN) private readonly _tenant_factory: TenantContextFactory,
    @inject(ONEDRIVE_CONNECTOR_TOKEN) private readonly _connector: OneDriveConnector,
    @inject(ONEDRIVE_MANIFEST_REPOSITORY_TOKEN)
    private readonly _manifests: OneDriveManifestRepository,
    @inject(OWNER_LEASE_TOKEN) private readonly _leases: OwnerLeasePort,
  ) {}

  /** Restores files from a snapshot to the target user's OneDrive. */
  async restore_onedrive(
    tenant_id: string,
    owner_id: string,
    options: OneDriveRestoreOptions,
  ): Promise<OneDriveRestoreResult> {
    // Under the run's abort signal, so Ctrl+C also ends a Graph retry or throttle wait (#682).
    // A run cancelled before it could build its own result restored nothing.
    return run_cancellable(
      options,
      () => this.restore_snapshot_entries(tenant_id, normalize_owner_id(owner_id), options),
      () => {
        finish_operation_progress(options, 'restore', 'onedrive', 0, 0, true);
        return empty_restore_result(options.snapshot_id);
      },
    );
  }

  /** Restores every selected snapshot entry, stopping at an interrupt. */
  private async restore_snapshot_entries(
    tenant_id: string,
    owner_id: string,
    options: OneDriveRestoreOptions,
  ): Promise<OneDriveRestoreResult> {
    if (begin_operation_progress(options, 'restore', 'onedrive')) {
      finish_operation_progress(options, 'restore', 'onedrive', 0, 0);
      return empty_restore_result(options.snapshot_id);
    }
    const tenant_ctx = await this._tenant_factory.create_readonly(tenant_id);
    try {
      const scope = { workload: 'onedrive', owner_id: owner_id, operation: 'restore' } as const;
      return await run_with_owner_lease_when_writable(this._leases, tenant_ctx, scope, (ctx) =>
        this.restore_leased_entries(ctx, tenant_id, owner_id, options),
      );
    } finally {
      tenant_ctx.destroy();
    }
  }

  /**
   * Restores the selected entries while holding the owner's lease: select from the snapshot chain,
   * resolve the target, start the run, restore the files and then the folders, and report.
   */
  private async restore_leased_entries(
    ctx: TenantContext,
    tenant_id: string,
    owner_id: string,
    options: OneDriveRestoreOptions,
  ): Promise<OneDriveRestoreResult> {
    const chain = await load_drive_chain_entries(
      onedrive_manifest_lookup(this._manifests),
      ctx,
      owner_id,
      options.snapshot_id,
      options,
    );
    // Before the drive listing, so a file filter that matches nothing fails without a Graph call.
    const selection = select_restore_entries(chain.entries, options.file_filter, options.rename_to);
    const target = await resolve_restore_target(this._connector, tenant_id, owner_id, options);
    const source = { connector: this._connector, ctx, tenant_id, owner_id, options };
    const run = start_restore_run(source, selection, target);
    const counts = await restore_selected_files(run);
    const files_done = counts.files_restored + counts.files_skipped === selection.files.length;
    const metadata_interrupted = await restore_selected_metadata(run, files_done);
    const stopped_early = !files_done || metadata_interrupted;
    const result = report_restore_outcome(run, counts, stopped_early, chain.unreadable_keys);
    return { ...result, ...chain.chain_report };
  }
}
