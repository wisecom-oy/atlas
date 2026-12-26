import type { TenantContext } from '@wisecom/atlas-types';
import { is_unrecordable_failure } from '@/services/backup/message-payload-store';
import { attribute_item_refusal } from '@wisecom/atlas-core/services/shared/graph-traffic/graph-item-attribution';
import { throw_if_storage_full } from '@wisecom/atlas-core/services/shared/error-classification/storage-full';
import { compute_content_digests } from '@wisecom/atlas-core/services/shared/stored-objects/content-digests';
import { logger } from '@wisecom/atlas-core/utils/logger';
import { append_all } from '@wisecom/atlas-core/utils/append-all';
import type { ManifestEntry, MessageAttachment } from '@wisecom/atlas-types';
import type { AttachmentEntry } from '@wisecom/atlas-types';
import type { ObjectLockPolicy } from '@wisecom/atlas-types';
import type { MessageCaptureScope } from '@/services/backup/mailbox-sync-run';
import { owner_mailbox_ref } from '@/services/shared/owner-mailbox-ref';

/** Invoked after each attachment is stored: (done_so_far, total_attachments). */
export type AttachmentProgressCallback = (done: number, total: number) => void;

/**
 * Fetches attachments for a message via the connector and stores each one
 * using content-addressed keys under attachments/{owner_id}/{keyed content name}.
 * The optional on_progress callback fires after each attachment is processed.
 */
export async function fetch_and_store_attachments(
  scope: MessageCaptureScope,
  message_id: string,
  on_progress?: AttachmentProgressCallback,
): Promise<AttachmentEntry[]> {
  const { ctx, connector, owner_id, object_lock_policy } = scope;
  const raw = await connector.fetch_attachments(owner_mailbox_ref(scope), message_id);
  const entries: AttachmentEntry[] = [];

  for (let i = 0; i < raw.length; i++) {
    entries.push(await store_single_attachment(ctx, raw[i]!, owner_id, object_lock_policy));
    on_progress?.(i + 1, raw.length);
  }
  return entries;
}

/**
 * Content-addressed storage for a single attachment, same dedup pattern as messages.
 *
 * An attachment with no bytes stores nothing. It is recorded as empty when it really has none, and
 * as `content_missing` when the connector could not read its content or Graph reported a size the
 * empty content does not match (issue #1073).
 */
async function store_single_attachment(
  ctx: TenantContext,
  att: MessageAttachment,
  owner_id: string,
  object_lock_policy?: ObjectLockPolicy,
): Promise<AttachmentEntry> {
  const has_content = att.content.length > 0;
  const digests = has_content ? compute_content_digests(ctx, att.content) : undefined;
  const checksum = digests?.checksum ?? '';
  const storage_key = digests ? `attachments/${owner_id}/${digests.content_name}` : '';

  if (has_content) {
    const exists = await ctx.storage.exists(storage_key);
    if (!exists) {
      const ciphertext = ctx.encrypt(att.content, storage_key);
      await ctx.storage.put(storage_key, ciphertext, undefined, object_lock_policy);
    }
  }

  return {
    attachment_id: att.attachment_id,
    name: att.name,
    content_type: att.content_type,
    size_bytes: att.size_bytes,
    storage_key,
    checksum,
    is_inline: att.is_inline,
    ...(att.content_id ? { content_id: att.content_id } : {}),
    ...(is_content_not_captured(att) ? { content_missing: true } : {}),
  };
}

/** True when the attachment came back without bytes it should have had. */
function is_content_not_captured(att: MessageAttachment): boolean {
  if (att.content.length > 0) return false;
  return att.content_missing === true || att.size_bytes > 0;
}

/** One loss line per attachment whose content the backup recorded as missing. */
function missing_content_losses(message_id: string, attachments: AttachmentEntry[]): string[] {
  return attachments
    .filter((att) => att.content_missing === true)
    .map((att) => `message ${message_id}: attachment "${att.name}" content not backed up`);
}

const DEFAULT_ATTACHMENT_CONCURRENCY = 3;

/** A JSON-fallback message whose attachments still need fetching into `entries[entry_index]`. */
export interface PendingAttachment {
  entry_index: number;
  message_id: string;
}

/** The folder state a flush fills in: entries gain attachments, failures and counts are recorded. */
export interface AttachmentFlushState {
  readonly entries: ManifestEntry[];
  readonly stats: { stored: number; deduplicated: number; att_stored: number };
  readonly pending_attachments: PendingAttachment[];
  readonly message_errors: string[];
  /** Attachments recorded without their content; errors that do not withhold the delta link. */
  readonly message_losses: string[];
}

/**
 * Drains all pending attachment fetches in parallel batches of `concurrency`.
 *
 * One failure used to reject the whole `Promise.all`, and the throw travelled out of
 * `sync_single_folder` into a folder-level error that discarded every entry already processed in
 * that folder. A message deleted between the delta page and the attachment fetch is enough to
 * trigger it, and Graph answers `ErrorItemNotFound` for that (issue #366).
 *
 * A permission or licensing failure still propagates: those are the operator's to fix, and
 * degrading the whole run quietly is the failure #372 describes. Any other failure is recorded in
 * `message_errors`, which leaves the folder incomplete so the next run fetches the message again
 * instead of a delta link moving past it for good (issue #615).
 *
 * An attachment stored without its content, such as one of a type this version cannot read, is
 * recorded in `message_losses`: the run reports it as an error, but a later run could capture no
 * more, so the delta link still moves on (issue #1073).
 *
 * Returns false when an interrupt left attachments unfetched. Those messages are already in
 * `entries` without attachments, so the folder must not count as complete or its delta link
 * would skip them for good (issue #434).
 */
export async function flush_pending_attachments(
  scope: MessageCaptureScope,
  state: AttachmentFlushState,
  is_interrupted: () => boolean,
  concurrency = DEFAULT_ATTACHMENT_CONCURRENCY,
): Promise<boolean> {
  const { entries, stats, pending_attachments: pending, message_errors, message_losses } = state;
  while (pending.length > 0) {
    // An interrupted run stops scheduling; what is already in flight finishes.
    if (is_interrupted()) {
      pending.length = 0;
      return false;
    }
    const batch = pending.splice(0, concurrency);
    const tasks = batch.map(async (p) => {
      try {
        const att = await fetch_and_store_attachments(scope, p.message_id);
        if (att && att.length > 0) {
          const losses = missing_content_losses(p.message_id, att);
          stats.att_stored += att.length - losses.length;
          append_all(message_losses, losses);
          entries[p.entry_index] = { ...entries[p.entry_index]!, attachments: att };
        }
      } catch (caught) {
        const err = await attribute_item_refusal(caught);
        if (is_unrecordable_failure(err)) throw err;
        const reason = err instanceof Error ? err.message : String(err);
        logger.warn(`Attachments for message ${p.message_id} could not be fetched: ${reason}`);
        message_errors.push(`message ${p.message_id}: attachments not backed up (${reason})`);
      }
    });

    const outcomes = await Promise.allSettled(tasks);
    for (const outcome of outcomes) {
      if (outcome.status === 'rejected') throw_if_storage_full(outcome.reason);
    }
    const rejected = outcomes.find((outcome) => outcome.status === 'rejected');
    if (rejected)
      throw rejected.reason instanceof Error ? rejected.reason : new Error(String(rejected.reason));
  }
  return true;
}
