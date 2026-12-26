import type {
  BackupProgressReporter,
  DeltaPageCallback,
  DeltaSyncResult,
  MailboxConnector,
  MailMessage,
  ManifestEntry,
  ObjectLockPolicy,
  OperationControlOptions,
  TenantContext,
} from '@wisecom/atlas-types';
import { calc_rate } from '@wisecom/atlas-core/services/shared/run-lifecycle/progress-rate';
import { throw_if_storage_full } from '@wisecom/atlas-core/services/shared/error-classification/storage-full';
import { DeltaPageLookahead } from '@/services/backup/delta-page-lookahead';
import {
  assert_delta_round_finished,
  drop_entries_removed_later,
} from '@/services/backup/delta-round-end';
import {
  create_folder_sync_state,
  store_folder_page,
  type FolderSyncState,
} from '@/services/backup/folder-page-store';
import { owner_mailbox_ref } from '@/services/shared/owner-mailbox-ref';

export interface FolderSyncResult {
  entries: ManifestEntry[];
  delta_link: string;
  /** Message IDs the delta reported as deleted or moved out of this folder. */
  removed_ids: string[];
  /**
   * True only when every page of the folder was fully processed and every message in it was
   * captured in full; the delta link MUST NOT be persisted otherwise.
   */
  complete: boolean;
  /** Whether the round was to list everything the folder holds, not what changed since a link. */
  read_in_full: boolean;
  /** Whether every page was read and stored, even when a message could not be captured in full. */
  listed_to_end: boolean;
  stored: number;
  deduplicated: number;
  attachments_stored: number;
  /**
   * Messages stored without their original MIME or their attachments, one line each. Any line
   * leaves the folder incomplete, so its delta link is withheld and the next run presents those
   * messages again (issues #614, #615).
   *
   * A folder-level error would discard the folder's other entries, and their blobs are already
   * in storage, so they would be orphans until a later run deduplicated them (issue #366).
   */
  message_errors: string[];
  folder_processed: number;
  /**
   * Messages stored without their original MIME because Exchange refused it for good (issue #812).
   * Reported as errors, so the run exits 2, but they do not withhold the delta link: no later run
   * could capture more, and holding the link back made every run read the whole folder again.
   */
  message_losses: string[];
  /** Per-folder problems that lost data but no message, e.g. reactions not read (issue #513). */
  warnings: string[];
  /** Messages stored without their reactions and pin; also summarised in `warnings`. */
  reactions_not_captured: number;
}

export interface FolderSyncParams {
  ctx: TenantContext;
  connector: MailboxConnector;
  tenant_id: string;
  owner_id: string;
  folder_id: string;
  folder_index: number;
  folder_total: number;
  global_total: number;
  global_processed_before: number;
  sync_start: number;
  progress: BackupProgressReporter;
  is_interrupted: () => boolean;
  is_hard_stopped: () => boolean;
  operation_control: OperationControlOptions;
  prev_delta_link?: string;
  previous_manifest_entries?: number;
  page_size?: number;
  object_lock_policy?: ObjectLockPolicy;
}

/** What the stale-delta safeguard looks at once a folder's delta round has been read. */
interface DeltaReadOutcome {
  readonly aborted: boolean;
  readonly prev_delta_link: string | undefined;
  readonly folder_processed: number;
  readonly folder_total: number;
  readonly previous_manifest_entries: number;
}

/**
 * Stale-delta safeguard: a saved link that returned nothing for a folder holding messages, while
 * the previous manifest stored nothing, means the earlier run stopped before storing anything, so
 * the folder is read again in full.
 */
function is_stale_delta_read(read: DeltaReadOutcome): boolean {
  return (
    !read.aborted &&
    Boolean(read.prev_delta_link) &&
    read.folder_processed === 0 &&
    read.folder_total > 0 &&
    read.previous_manifest_entries === 0
  );
}

/** One delta page as the connector hands it over. */
interface StreamedPage {
  /** Messages the round has handed over so far, this page included. */
  readonly total_items: number;
  readonly messages: MailMessage[];
}

/** One delta round as read and stored. */
interface DeltaRound {
  readonly delta: DeltaSyncResult;
  /** False when a stop left a page, or part of one, unstored; the delta link is then withheld. */
  readonly stored_in_full: boolean;
}

/** The pieces one folder sync shares between its delta rounds. */
interface FolderDeltaReader {
  readonly params: FolderSyncParams;
  readonly lookahead: DeltaPageLookahead<StreamedPage>;
  readonly on_page: DeltaPageCallback;
}

/**
 * Runs a delta sync for one folder, storing each page as it arrives while the connector reads the
 * next one (issue #796).
 *
 * Pages are stored one at a time and in delta order, each page's messages with up to four in
 * flight. The delta link is reported `complete` only once every page of the round is stored in
 * full, so an interrupted or failed folder keeps its previous link and is read again.
 */
export async function sync_single_folder(params: FolderSyncParams): Promise<FolderSyncResult> {
  const state = create_folder_sync_state();
  const paging_start = Date.now();
  let streamed = false;

  const lookahead = new DeltaPageLookahead<StreamedPage>((page) =>
    store_streamed_page(params, state, page, paging_start),
  );
  const reader: FolderDeltaReader = {
    params,
    lookahead,
    on_page: (_page, total_items, messages) => {
      streamed = true;
      return lookahead.hand_over({ total_items, messages });
    },
  };

  let round = await read_delta_round(reader, params.prev_delta_link);
  const is_stale = is_stale_delta_read({
    aborted: !round.stored_in_full,
    prev_delta_link: params.prev_delta_link,
    folder_processed: state.folder_processed,
    folder_total: params.folder_total,
    previous_manifest_entries: params.previous_manifest_entries ?? 0,
  });
  if (is_stale) round = await read_delta_round(reader, undefined);

  // Set whenever any page or message is skipped; blocks delta-link persistence (issue #23).
  let aborted = !round.stored_in_full;
  if (!aborted) assert_delta_round_finished(round.delta);
  // A connector that never called on_page returned the round's messages instead.
  if (!streamed) aborted = !(await store_folder_page(params, state, round.delta.messages));

  const read_in_full = !params.prev_delta_link || is_stale || round.delta.delta_reset;
  return build_folder_sync_result(state, round.delta, { aborted, read_in_full });
}

/**
 * Reads one delta round and waits until its last page is stored.
 *
 * A read that fails can leave the page before it still being stored. That page settles before the
 * failure leaves here, so nothing of the folder is in flight when the caller records it as failed.
 * The read's failure is the one reported, unless the page ran out of storage, which ends the run.
 */
async function read_delta_round(
  reader: FolderDeltaReader,
  delta_link: string | undefined,
): Promise<DeltaRound> {
  const { connector, folder_id, page_size } = reader.params;
  let delta: DeltaSyncResult;
  try {
    delta = await connector.fetch_delta(
      owner_mailbox_ref(reader.params),
      folder_id,
      delta_link,
      reader.on_page,
      page_size,
    );
  } catch (err) {
    throw_if_storage_full(await reader.lookahead.settle());
    throw err;
  }
  return { delta, stored_in_full: await reader.lookahead.drain() };
}

/**
 * Stores a page the connector streamed, unless the run was stopped before it started. Resolves
 * false when the page was not stored in full.
 */
async function store_streamed_page(
  params: FolderSyncParams,
  state: FolderSyncState,
  page: StreamedPage,
  paging_start: number,
): Promise<boolean> {
  if (params.is_hard_stopped()) return false;
  report_paging_progress(params, page.total_items, paging_start);
  if (params.is_interrupted()) return false;
  return store_folder_page(params, state, page.messages);
}

/** Reports how many messages the delta round has handed over and how fast they arrive. */
function report_paging_progress(
  params: FolderSyncParams,
  total_items: number,
  paging_start: number,
): void {
  const page_rate = calc_rate(total_items, Date.now() - paging_start);
  const remaining = params.global_total - params.global_processed_before - total_items;
  const eta = page_rate > 0 ? remaining / page_rate : 0;
  params.progress.update_paging(params.folder_index, total_items, page_rate, eta);
}

/** Builds the folder's result from what was stored and how its delta round ended. */
function build_folder_sync_result(
  state: FolderSyncState,
  delta: DeltaSyncResult,
  round: { readonly aborted: boolean; readonly read_in_full: boolean },
): FolderSyncResult {
  const { stats, message_errors, message_losses } = state;
  return {
    entries: drop_entries_removed_later(state.entries, delta.removed_ids),
    delta_link: delta.delta_link,
    removed_ids: delta.removed_ids,
    // A message stored without its MIME or attachments is not presented again by a delta link
    // that moved past it, so a failure holds the link back like an interrupt does.
    complete: !round.aborted && message_errors.length === 0,
    read_in_full: round.read_in_full,
    listed_to_end: !round.aborted,
    stored: stats.stored,
    deduplicated: stats.deduplicated,
    attachments_stored: stats.att_stored,
    message_errors,
    folder_processed: state.folder_processed,
    message_losses,
    warnings:
      stats.reactions_failed > 0
        ? [
            `reactions and pin not captured for ${stats.reactions_failed} message(s); they are read again only when the message changes`,
          ]
        : [],
    reactions_not_captured: stats.reactions_failed,
  };
}
