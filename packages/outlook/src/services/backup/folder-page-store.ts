import type {
  BackupProgressReporter,
  MailMessage,
  ManifestEntry,
  OperationControlOptions,
} from '@wisecom/atlas-types';
import { calc_rate } from '@wisecom/atlas-core/services/shared/run-lifecycle/progress-rate';
import { throw_if_storage_full } from '@wisecom/atlas-core/services/shared/error-classification/storage-full';
import { emit_operation_progress } from '@wisecom/atlas-core/services/shared/run-lifecycle/operation-progress';
import {
  flush_pending_attachments,
  type PendingAttachment,
} from '@/services/backup/attachment-storage-sync';
import type { MessageCapture } from '@/services/backup/folder-message-processor';
import type { MessageCaptureScope } from '@/services/backup/mailbox-sync-run';
import { capture_page_messages } from '@/services/backup/message-page-capture';
import {
  capture_page_extended_properties,
  with_extended_properties,
  type PageExtendedProperties,
} from '@/services/backup/message-payload-store';

/** What storing a folder's pages needs beyond the messages: where they go and how to report. */
export interface FolderPageScope extends MessageCaptureScope {
  readonly folder_index: number;
  readonly global_total: number;
  readonly global_processed_before: number;
  readonly sync_start: number;
  readonly progress: BackupProgressReporter;
  readonly is_interrupted: () => boolean;
  readonly operation_control: OperationControlOptions;
}

/**
 * What one folder's sync has stored so far. Pages are stored one at a time, and a page's messages
 * are recorded together once the page is captured, so nothing here changes while messages are in
 * flight except the processed count that progress reports.
 */
export interface FolderSyncState {
  readonly entries: ManifestEntry[];
  /** Where each stored message is in `entries`, so a newer copy of it replaces its entry. */
  readonly entry_index_by_id: Map<string, number>;
  readonly stats: {
    stored: number;
    deduplicated: number;
    att_stored: number;
    reactions_failed: number;
  };
  readonly pending_attachments: PendingAttachment[];
  readonly message_errors: string[];
  readonly message_losses: string[];
  folder_processed: number;
}

/** Returns the state of a folder sync that has stored nothing yet. */
export function create_folder_sync_state(): FolderSyncState {
  return {
    entries: [],
    entry_index_by_id: new Map(),
    stats: { stored: 0, deduplicated: 0, att_stored: 0, reactions_failed: 0 },
    pending_attachments: [],
    message_errors: [],
    message_losses: [],
    folder_processed: 0,
  };
}

/**
 * Stores one delta page: captures its messages concurrently while its reactions and pins are read,
 * records them in page order, then fetches the attachments of any message stored from JSON.
 *
 * Resolves true only when every message of the page and all their attachments are stored. False
 * means an interrupt left some out, so the folder's delta link must not be saved (issues #23, #434).
 */
export async function store_folder_page(
  scope: FolderPageScope,
  state: FolderSyncState,
  messages: readonly MailMessage[],
): Promise<boolean> {
  // Read for the page, not per message: reactions and pin belong to the manifest entry, so a message
  // whose content dedups still needs them, and the batch costs one round trip per 20. The entry
  // needs them only once the message is stored, so the read runs beside the captures (issue #796).
  // Started first: it is one request chained over the whole page, so it should not queue behind
  // the captures for one of the mailbox's request slots.
  const reading_properties = capture_page_extended_properties(scope, messages);
  const capturing = capture_page_messages(scope, messages, {
    is_interrupted: scope.is_interrupted,
    on_captured: (message) => report_message_stored(scope, state, message),
  });
  const [page, properties] = await settle_both_page_reads(capturing, reading_properties);
  state.stats.reactions_failed += properties.failed;
  record_page_captures(state, messages, page.captures, properties);

  const drained = await flush_pending_attachments(scope, state, scope.is_interrupted);
  return drained && !page.interrupted;
}

/**
 * Waits for the message captures and the property read of one page, which run side by side.
 *
 * Both settle before a failure of either leaves here, so nothing of the page is still in flight
 * when the folder fails. A full storage is reported over any other failure, since it ends the run;
 * otherwise the captures' failure is, then the property read's.
 */
async function settle_both_page_reads<TCaptures, TProperties>(
  capturing: Promise<TCaptures>,
  reading_properties: Promise<TProperties>,
): Promise<[TCaptures, TProperties]> {
  const [captures, properties] = await Promise.allSettled([capturing, reading_properties]);
  if (captures.status === 'rejected') throw_if_storage_full(captures.reason);
  if (properties.status === 'rejected') throw_if_storage_full(properties.reason);
  if (captures.status === 'rejected') throw as_error(captures.reason);
  if (properties.status === 'rejected') throw as_error(properties.reason);
  return [captures.value, properties.value];
}

/** The rejection itself when it is an Error, so its class and identity reach the caller. */
function as_error(reason: unknown): Error {
  return reason instanceof Error ? reason : new Error(String(reason));
}

/**
 * Adds a page's captures to the folder in page order, whatever order they finished in, each with
 * the reactions and pin read for it. A message the round listed again after it changed replaces its
 * earlier entry and is not counted twice (issue #1143).
 */
function record_page_captures(
  state: FolderSyncState,
  messages: readonly MailMessage[],
  captures: readonly MessageCapture[],
  properties: PageExtendedProperties,
): void {
  captures.forEach((capture, index) => {
    const message_id = messages[index]!.message_id;
    const earlier_index = state.entry_index_by_id.get(message_id);
    const entry_index = earlier_index ?? state.entries.length;
    if (earlier_index === undefined) {
      if (capture.was_new) state.stats.stored++;
      else state.stats.deduplicated++;
    }
    const is_repeat = earlier_index !== undefined;
    push_line_once(state.message_errors, capture.error, is_repeat);
    push_line_once(state.message_losses, capture.loss, is_repeat);
    if (capture.attachments_pending) state.pending_attachments.push({ entry_index, message_id });
    state.entry_index_by_id.set(message_id, entry_index);
    state.entries[entry_index] = with_extended_properties(
      capture.manifest_entry,
      properties.by_message.get(message_id),
    );
  });
}

/** Adds a message's line, unless it is a repeat whose earlier copy already put it there. */
function push_line_once(lines: string[], line: string | undefined, is_repeat: boolean): void {
  if (line === undefined || (is_repeat && lines.includes(line))) return;
  lines.push(line);
}

/** Counts one more stored message and reports the folder's and the run's progress. */
function report_message_stored(
  scope: FolderPageScope,
  state: FolderSyncState,
  message: MailMessage,
): void {
  if (!state.entry_index_by_id.has(message.message_id)) state.folder_processed++;
  const processed = scope.global_processed_before + state.folder_processed;
  const rate = calc_rate(processed, Date.now() - scope.sync_start);
  const eta = rate > 0 ? (scope.global_total - processed) / rate : 0;
  scope.progress.update_total(processed, scope.global_total, rate, eta);
  scope.progress.update_active(scope.folder_index, state.folder_processed, rate, eta);
  emit_operation_progress(scope.operation_control, {
    operation: 'backup',
    workload: 'outlook',
    phase: 'processing',
    processed,
    total: scope.global_total,
    current: message.subject ?? message.message_id,
    rate,
  });
}
