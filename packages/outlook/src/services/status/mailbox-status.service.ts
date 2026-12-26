import { normalize_owner_id } from '@wisecom/atlas-core/services/shared/identifier-normalization';
import { inject, injectable } from 'inversify';
import type { TenantContext, TenantContextFactory } from '@wisecom/atlas-types';
import type { MailboxConnector, MailboxRef, MailFolder } from '@wisecom/atlas-types';
import type { ManifestRepository, MailboxDeltaCursorRepository } from '@wisecom/atlas-types';
import type { StatusUseCase, MailboxStatusResult, FolderStatus } from '@wisecom/atlas-types';
import { assert_mailbox_exists } from '@/services/shared/mailbox-assertions';
import {
  TENANT_CONTEXT_FACTORY_TOKEN,
  MAILBOX_CONNECTOR_TOKEN,
  MANIFEST_REPOSITORY_TOKEN,
  MAILBOX_DELTA_CURSOR_REPOSITORY_TOKEN,
} from '@wisecom/atlas-types';
import { peek_folder_or_record_error } from '@/services/status/folder-delta-peek';
import { find_missing_chain_links } from '@wisecom/atlas-core/services/shared/snapshot-manifests/snapshot-chain-check';
import { load_owner_erasure } from '@wisecom/atlas-core/services/shared/snapshot-manifests/owner-erasure-record';
import { resume_since_erasure } from '@/services/shared/resumable-delta-links';
import { owner_mailbox_ref } from '@/services/shared/owner-mailbox-ref';

/** The status row for a folder with no saved delta link. */
function never_backed_up_folder(folder: MailFolder): FolderStatus {
  return {
    folder_id: folder.folder_id,
    folder_name: folder.folder_path,
    has_backup: false,
    pending_new: 0,
    pending_removed: 0,
    pending_capped: false,
    checkpoint_expired: false,
    is_up_to_date: false,
  };
}

@injectable()
export class MailboxStatusService implements StatusUseCase {
  constructor(
    @inject(TENANT_CONTEXT_FACTORY_TOKEN) private readonly _tenant_factory: TenantContextFactory,
    @inject(MAILBOX_CONNECTOR_TOKEN) private readonly _connector: MailboxConnector,
    @inject(MANIFEST_REPOSITORY_TOKEN) private readonly _manifests: ManifestRepository,
    @inject(MAILBOX_DELTA_CURSOR_REPOSITORY_TOKEN)
    private readonly _cursors: MailboxDeltaCursorRepository,
  ) {}

  /**
   * Peeks at Graph delta state to report whether a mailbox backup is current. Rejects with
   * `AuthError` or `MailboxNotLicensedError` when Graph refuses the peek.
   */
  async check_mailbox_status(tenant_id: string, owner_id: string): Promise<MailboxStatusResult> {
    owner_id = normalize_owner_id(owner_id);
    const mailbox = owner_mailbox_ref({ tenant_id, owner_id });
    await assert_mailbox_exists(this._connector, mailbox);

    const ctx = await this._tenant_factory.create_readonly(tenant_id);
    try {
      // A damaged head manifest is named in the result instead of failing the mailbox (#631).
      const latest = await this._manifests.find_latest_readable(ctx, owner_id);
      const previous = latest.manifest;
      // Legacy manifests carry mutable-ID delta links (issue #48); resuming
      // them with the immutable preference would mix ID formats, so peek
      // treats them as "no saved state" — every folder reports pending.
      // Delta links live in the cursor as of #370; a mailbox last backed up by an older release
      // still has them only in its head manifest. A cursor that outlived its snapshot is not
      // resumed by the next backup, so every folder reports pending (issues #703, #704), and nor is
      // anything from before an erasure of the mailbox (issue #1154).
      const cursor = await this._cursors.load(ctx, owner_id);
      const erasure = await load_owner_erasure(ctx.storage, { workload: 'outlook', owner_id });
      const resumed = resume_since_erasure(erasure, latest, cursor, (head) =>
        head?.id_format === 'immutable' ? head.delta_links : {},
      );
      // Nor does it extend a chain with a missing snapshot, once the owner was not erased (#1217).
      const extends_gap = !resumed.starts_over && (await this.has_chain_gap(ctx, owner_id));
      const saved_links = extends_gap ? {} : resumed.saved_links;

      const all_folders = await this._connector.list_mail_folders(mailbox);
      const folder_statuses = await this.peek_all_folders(mailbox, all_folders, saved_links);

      const total_pending = folder_statuses.reduce(
        (sum, f) => sum + f.pending_new + f.pending_removed,
        0,
      );

      return {
        owner_id,
        last_backup_at: previous?.created_at,
        last_snapshot_id: previous?.snapshot_id,
        total_folders: all_folders.length,
        folders: folder_statuses,
        // Every folder's own flag, not the pending total: a folder whose peek failed reports no
        // pending changes and would otherwise read as up to date (issues #298, #630).
        is_up_to_date: folder_statuses.every((f) => f.is_up_to_date),
        total_pending_changes: total_pending,
        pending_capped: folder_statuses.some((f) => f.pending_capped),
        ...(latest.unreadable_keys.length > 0 ? { unreadable_keys: latest.unreadable_keys } : {}),
      };
    } finally {
      ctx.destroy();
    }
  }

  /** Whether snapshots that the mailbox's newest ones build on are gone. */
  private async has_chain_gap(ctx: TenantContext, owner_id: string): Promise<boolean> {
    const listing = await this._manifests.list_snapshot_summaries(ctx, owner_id);
    const missing = await find_missing_chain_links(listing, (key) =>
      this._manifests.read_manifest_at(ctx, key),
    );
    return missing.length > 0;
  }

  private async peek_all_folders(
    mailbox: MailboxRef,
    folders: MailFolder[],
    saved_links: Record<string, string>,
  ): Promise<FolderStatus[]> {
    const results: FolderStatus[] = [];
    for (const folder of folders) {
      const delta_link = saved_links[folder.folder_id];
      results.push(
        delta_link
          ? await peek_folder_or_record_error(this._connector, mailbox, folder, delta_link)
          : never_backed_up_folder(folder),
      );
    }
    return results;
  }
}
