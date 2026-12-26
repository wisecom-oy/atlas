import { find_missing_chain_links } from '@wisecom/atlas-core/services/shared/snapshot-manifests/snapshot-chain-check';
import { assert_mailbox_exists } from '@/services/shared/mailbox-assertions';
import type {
  HeldOwnerLease,
  MailboxConnector,
  MailboxPurpose,
  OutlookSnapshotSummary,
  ReadableSnapshotSummaries,
  Snapshot,
  SyncOptions,
  TenantContext,
} from '@wisecom/atlas-types';
import type { BackupMailbox } from '@/services/backup/mailbox-sync-run';
import {
  resolve_resume_state,
  type MailboxResumeState,
  type MailboxRunPersistence,
} from '@/services/backup/mailbox-run-persister';
import { distinct_unreadable_keys } from '@/services/backup/run-object-count';
import { create_pending_snapshot } from '@/services/backup/snapshot-manifest-builder';
import {
  resolve_backup_folders,
  type ResolvedBackupFolders,
} from '@/services/shared/folder-selector';
import { owner_mailbox_ref } from '@/services/shared/owner-mailbox-ref';

/** The ports a mailbox backup reads its starting state through. */
export interface MailboxSyncSources extends MailboxRunPersistence {
  readonly connector: MailboxConnector;
}

/**
 * What a mailbox backup knows before it reads its first folder: the mailbox's purpose, the folders
 * it walks, the pending snapshot, where the last run left off, and the chain it extends.
 */
export interface MailboxSyncPlan {
  readonly mailbox_purpose: MailboxPurpose | undefined;
  readonly folder_selection: ResolvedBackupFolders;
  readonly snapshot: Snapshot;
  readonly sync_start: number;
  readonly resume: MailboxResumeState;
  readonly chain_rows: ReadableSnapshotSummaries<OutlookSnapshotSummary>;
  /** Damaged manifest keys the resume read and the chain listing reported, each once. */
  readonly unreadable_keys: string[];
  /** Snapshots the newest ones build on that are gone; the run then reads in full (issue #1217). */
  readonly missing_snapshot_ids: string[];
}

/**
 * Resolves a backup's starting state in the order the run has always read it: the mailbox, its
 * purpose, the selected folders, then the snapshot chain and the resume state.
 */
export async function resolve_mailbox_sync_plan(
  sources: MailboxSyncSources,
  ctx: TenantContext,
  lease: HeldOwnerLease,
  mailbox: BackupMailbox,
  options: SyncOptions,
): Promise<MailboxSyncPlan> {
  const { tenant_id, owner_id } = mailbox;
  const mailbox_ref = owner_mailbox_ref(mailbox);
  await assert_mailbox_exists(sources.connector, mailbox_ref);
  const mailbox_purpose = await sources.connector.get_mailbox_purpose?.(mailbox_ref);
  const folder_selection = await resolve_backup_folders(
    sources.connector,
    { tenant_id, owner_id },
    {
      folder_filter: options.folder_filter,
      exclude_junk: options.exclude_junk,
      include_recoverable_items: options.include_recoverable_items,
    },
  );
  const snapshot = create_pending_snapshot(
    { tenant_id, owner_id },
    {
      owner_email: options.owner_email,
      owner_display_name: options.owner_display_name,
    },
  );
  const sync_start = Date.now();

  // Read even on a full run: the snapshot it writes still heads the whole chain (issue #711).
  const chain_rows = await sources.manifests.list_snapshot_summaries(ctx, owner_id);
  const missing_snapshot_ids = await find_missing_chain_links(chain_rows, (key) =>
    sources.manifests.read_manifest_at(ctx, key),
  );
  const resume = await resolve_resume_state(
    { manifests: sources.manifests, cursors: sources.cursors },
    ctx,
    lease,
    owner_id,
    options.force_full === true,
    missing_snapshot_ids,
  );
  const unreadable_keys = distinct_unreadable_keys(
    resume.unreadable_keys,
    chain_rows.unreadable_keys,
  );
  return {
    mailbox_purpose,
    folder_selection,
    snapshot,
    sync_start,
    resume,
    chain_rows,
    unreadable_keys,
    missing_snapshot_ids: resume.starts_over === true ? [] : missing_snapshot_ids,
  };
}
