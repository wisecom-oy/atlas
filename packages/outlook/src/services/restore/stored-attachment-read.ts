import { get_active_abort_signal } from '@wisecom/atlas-core/services/shared/graph-traffic/graph-request-context';
import {
  read_content_to_restore,
  throw_if_storage_read_failed,
} from '@wisecom/atlas-core/services/shared/stored-objects/storage-read-failure';
import type { AttachmentEntry, TenantContext } from '@wisecom/atlas-types';
import { assert_restored_content_matches } from '@/services/restore/restored-content-verifier';
import { attachment_content_state } from '@/services/shared/attachment-content-state';

/**
 * One attachment of a message stored as Graph JSON: its verified bytes, why they cannot be used, or
 * `not_captured` when the backup holds no content for it.
 */
export type StoredAttachmentRead =
  | { readonly attachment: AttachmentEntry; readonly content: Buffer }
  | { readonly attachment: AttachmentEntry; readonly error: unknown }
  | { readonly attachment: AttachmentEntry; readonly not_captured: true };

/**
 * Reads every attachment of a message before the message is created. An Outlook restore does not
 * compare against the mailbox, so a rerun could not finish a message that storage left without its
 * attachments (issue #1230). The files are held together, as those of a MIME message are, bounded
 * by the size Exchange allows one message.
 *
 * A damaged attachment is returned with its error. A failure of storage throws a
 * `StorageReadFailure`, and a cancelled run its abort reason.
 */
export async function read_entry_attachments(
  ctx: TenantContext,
  attachments: readonly AttachmentEntry[],
): Promise<StoredAttachmentRead[]> {
  const reads: StoredAttachmentRead[] = [];
  for (const attachment of attachments) {
    get_active_abort_signal()?.throwIfAborted();
    reads.push(await read_attachment(ctx, attachment));
  }
  return reads;
}

/**
 * Reads one attachment. It is verified against the manifest checksum, so a substituted blob fails
 * this attachment rather than being uploaded under another one's name (issue #340).
 */
async function read_attachment(
  ctx: TenantContext,
  attachment: AttachmentEntry,
): Promise<StoredAttachmentRead> {
  const state = attachment_content_state(attachment);
  if (state === 'missing') return { attachment, not_captured: true };
  if (state === 'empty') return { attachment, content: Buffer.alloc(0) };
  try {
    const content = await read_content_to_restore(ctx, attachment.storage_key);
    assert_restored_content_matches(
      `attachment "${attachment.name}"`,
      content,
      attachment.checksum,
    );
    return { attachment, content };
  } catch (err) {
    throw_if_storage_read_failed(err);
    return { attachment, error: err };
  }
}
