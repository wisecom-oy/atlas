import { NotFoundError } from '@wisecom/atlas-types';
import type {
  ChainReadOptions,
  ChainReadReport,
  MailboxConnector,
  MailFolder,
  ManifestEntry,
  ManifestRepository,
  TenantContext,
} from '@wisecom/atlas-types';
import {
  fold_snapshot_chain,
  resolve_message_ref,
  type FoldedSnapshotChain,
} from '@/services/shared/manifest-chain';
import { filter_entries_by_folder_name } from '@/services/restore/folder-restore-planner';
import { apply_recoverable_items_policy } from '@/services/restore/recoverable-items-filter';
import { list_selectable_folders } from '@/services/shared/recorded-folder-catalog';
import { backfill_missing_folder_ids } from '@/services/restore/restore-execution-orchestrator';

/** Entry filters shared by `restore -s` and `save -s`. */
export interface SnapshotEntryFilter extends ChainReadOptions {
  readonly message_ref?: string;
  readonly folder_name?: string;
  readonly include_recoverable_items?: boolean;
}

/** The snapshot a restore or save reads, and the tenant it belongs to. */
export interface SourceSnapshot {
  readonly tenant_id: string;
  readonly snapshot_id: string;
}

/** The mailbox a snapshot belongs to and the entries selected from its chain. */
export interface ResolvedSnapshotEntries {
  readonly owner_id: string;
  readonly entries: ManifestEntry[];
  /** The folders the snapshot's chain records, which name the entries' folders. */
  readonly recorded_folders: readonly MailFolder[];
  readonly chain_report: ChainReadReport;
}

/**
 * Selects a snapshot's entries from its whole delta chain, newest version per `object_id`, then
 * applies the folder or message filter (issue #432) and the Recoverable Items policy.
 */
export async function resolve_snapshot_entries(
  ctx: TenantContext,
  manifests: ManifestRepository,
  connector: MailboxConnector,
  snapshot: SourceSnapshot,
  filter: SnapshotEntryFilter,
): Promise<ResolvedSnapshotEntries> {
  const { tenant_id, snapshot_id } = snapshot;
  const chain = await fold_snapshot_chain(manifests, ctx, snapshot_id, filter);
  // The policy runs on the selection, so its skip count names only what was asked for (#701).
  const selected = await select_requested_entries(ctx, connector, tenant_id, chain, filter);
  const entries = apply_recoverable_items_policy(selected, filter.include_recoverable_items);
  const { target, recorded_folders, chain_report } = chain;
  return { owner_id: target.owner_id, entries, recorded_folders, chain_report };
}

/**
 * Narrows the folded chain to the message or folder the filter names, or keeps it whole. The
 * chain's target resolves a message index and its recorded folders name the folders.
 * Throws `NotFoundError` when the message reference names no message, so a mistyped `--message`
 * fails before any restore folder or archive is created (issue #735).
 */
async function select_requested_entries(
  ctx: TenantContext,
  connector: MailboxConnector,
  tenant_id: string,
  chain: FoldedSnapshotChain,
  filter: SnapshotEntryFilter,
): Promise<ManifestEntry[]> {
  const { target, entries: merged, recorded_folders } = chain;
  if (filter.message_ref) {
    // Resolved against the unfiltered chain, so `-r 5` names the same message with or without
    // `--include-recoverable-items`.
    const entry = resolve_message_ref(target, merged, filter.message_ref);
    if (!entry) {
      throw new NotFoundError(
        `No message matches "${filter.message_ref}" in snapshot ${target.snapshot_id}`,
      );
    }
    return [entry];
  }

  if (filter.folder_name) {
    await backfill_missing_folder_ids(ctx, merged);
    const source = { connector, tenant_id, owner_id: target.owner_id, recorded_folders };
    const folders = await list_selectable_folders(source, merged, filter.folder_name);
    return filter_entries_by_folder_name(merged, filter.folder_name, folders);
  }

  return merged;
}
