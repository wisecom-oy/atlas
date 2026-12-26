import type {
  ChainReadOptions,
  ChainReadReport,
  MailboxConnector,
  MailFolder,
  ManifestEntry,
  ManifestRepository,
  OutlookSnapshotSummary,
  TenantContext,
} from '@wisecom/atlas-types';
import { UnreadableObjectsError } from '@wisecom/atlas-types';
import { visit_chain_manifests } from '@wisecom/atlas-core/services/shared/snapshot-manifests/chain-manifest-reads';
import { SnapshotChainCheck } from '@wisecom/atlas-core/services/shared/snapshot-manifests/snapshot-chain-check';
import { filter_manifests_by_date } from '@/services/shared/manifest-entry-merger';
import { RecordedFolderList } from '@/services/shared/recorded-folder-list';
import { SnapshotChainMerge } from '@/services/shared/snapshot-chain-merge';
import { filter_entries_by_folder_name } from '@/services/restore/folder-restore-planner';
import { apply_recoverable_items_policy } from '@/services/restore/recoverable-items-filter';
import { backfill_missing_folder_ids } from '@/services/restore/restore-execution-orchestrator';
import { list_selectable_folders } from '@/services/shared/recorded-folder-catalog';

/** Entry filters shared by `restore -m` and `save -m`. */
export interface MailboxEntryFilter extends ChainReadOptions {
  readonly folder_name?: string;
  readonly include_recoverable_items?: boolean;
  readonly start_date?: Date;
  readonly end_date?: Date;
}

/** The mailbox a backup, restore or save reads from, and the tenant it belongs to. */
export interface SourceMailbox {
  readonly tenant_id: string;
  readonly owner_id: string;
}

/** The entries selected from a mailbox's snapshots in the date range. */
export interface ResolvedMailboxEntries {
  /** The snapshots in the date range. */
  readonly snapshot_count: number;
  readonly entries: ManifestEntry[];
  /**
   * The folders every snapshot of the mailbox records, those in the date range first. An entry can
   * be carried from a snapshot older than the range, and only that snapshot records its folder.
   */
  readonly recorded_folders: readonly MailFolder[];
  /** What the snapshots in the date range build on that is missing. */
  readonly chain_report: ChainReadReport;
}

/** The folded entries, and what the snapshots in the date range build on that is missing. */
type FoldedMailbox = Omit<ResolvedMailboxEntries, 'snapshot_count'>;

/**
 * Merges every snapshot of a mailbox in the date range, newest version per `object_id`, then
 * applies the folder filter and the Recoverable Items policy, in that order so the policy's skip
 * count names only what the filter selected (issue #701). Folders are named from the
 * snapshots' recorded folders first, so a folder deleted since the backup is still selectable
 * and a mailbox Graph no longer serves needs no live listing (issue #713).
 */
export async function resolve_mailbox_entries(
  ctx: TenantContext,
  manifests: ManifestRepository,
  connector: MailboxConnector,
  mailbox: SourceMailbox,
  filter: MailboxEntryFilter,
): Promise<ResolvedMailboxEntries> {
  const { tenant_id, owner_id } = mailbox;
  const rows = await list_mailbox_rows(ctx, manifests, owner_id);
  const in_range = filter_manifests_by_date(rows, filter.start_date, filter.end_date);
  if (in_range.length === 0) {
    return { snapshot_count: 0, entries: [], recorded_folders: [], chain_report: {} };
  }

  const folded = await fold_mailbox(ctx, manifests, rows, in_range, filter);
  const { entries: merged, recorded_folders, chain_report } = folded;
  let selected = merged;
  if (filter.folder_name) {
    await backfill_missing_folder_ids(ctx, merged);
    const source = { connector, tenant_id, owner_id, recorded_folders };
    const folders = await list_selectable_folders(source, merged, filter.folder_name);
    selected = filter_entries_by_folder_name(merged, filter.folder_name, folders);
  }
  const entries = apply_recoverable_items_policy(selected, filter.include_recoverable_items);
  return { snapshot_count: in_range.length, entries, recorded_folders, chain_report };
}

/**
 * Lists a mailbox's snapshots, newest first and by key within one instant, refusing when a manifest
 * without a row is damaged: its place in time is unknown, so the merge may need it.
 */
async function list_mailbox_rows(
  ctx: TenantContext,
  manifests: ManifestRepository,
  owner_id: string,
): Promise<OutlookSnapshotSummary[]> {
  const listing = await manifests.list_snapshot_summaries(ctx, owner_id);
  if (listing.unreadable_keys.length > 0) throw mailbox_refusal(listing.unreadable_keys);
  return [...listing.summaries].sort(
    (a, b) =>
      b.created_at.getTime() - a.created_at.getTime() || (a.manifest_key < b.manifest_key ? -1 : 1),
  );
}

/**
 * Folds the mailbox's manifests, newest first and one at a time (issue #1169). Those in the range
 * give the messages. Older ones only say where a message was, and all of them name folders. Only
 * the snapshots in the range are checked for missing ones they build on (issue #1217).
 */
async function fold_mailbox(
  ctx: TenantContext,
  manifests: ManifestRepository,
  rows: readonly OutlookSnapshotSummary[],
  in_range: readonly OutlookSnapshotSummary[],
  options: ChainReadOptions,
): Promise<FoldedMailbox> {
  const merge = new SnapshotChainMerge();
  const range_folders = new RecordedFolderList();
  const other_folders = new RecordedFolderList();
  const merged_rows = new Set(in_range);
  const oldest_in_range = in_range.at(-1)!.created_at.getTime();
  const check = new SnapshotChainCheck({ summaries: [...rows], unreadable_keys: [] });

  const { refused_keys, first_error } = await visit_chain_manifests(
    rows,
    (key) => manifests.read_manifest_at(ctx, key),
    (manifest, row) => {
      if (merged_rows.has(row)) {
        check.add(manifest);
        merge.add(manifest);
        range_folders.add(manifest);
        return;
      }
      other_folders.add(manifest);
      if (row.created_at.getTime() < oldest_in_range) merge.add_location_history(manifest);
    },
  );
  if (refused_keys.length > 0) throw mailbox_refusal(refused_keys, first_error);
  // The first record of a folder names it, so the range's own come first.
  return {
    entries: merge.entries(),
    recorded_folders: [...range_folders.list(), ...other_folders.list()],
    chain_report: check.settle(
      { workload: 'Outlook', snapshot_id: in_range[0]!.snapshot_id },
      options,
    ),
  };
}

/** The error a mailbox with damaged or missing manifests is refused with. */
function mailbox_refusal(keys: string[], cause?: Error): UnreadableObjectsError {
  return new UnreadableObjectsError(
    `${keys.length} Outlook manifest(s) of this mailbox could not be read`,
    keys,
    cause ? { cause } : undefined,
  );
}
