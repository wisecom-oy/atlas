import { get_active_abort_signal } from '@wisecom/atlas-core/services/shared/graph-traffic/graph-request-context';
import {
  read_content_to_restore,
  throw_if_storage_read_failed,
} from '@wisecom/atlas-core/services/shared/stored-objects/storage-read-failure';
import type { CalendarAttachmentRecord, TenantContext } from '@wisecom/atlas-types';

import { assert_checksum } from '@/services/shared/content-objects';

/** One stored attachment: its verified bytes, or why they cannot be used. */
export type EventAttachmentRead =
  | { readonly attachment: CalendarAttachmentRecord; readonly content: Buffer }
  | { readonly attachment: CalendarAttachmentRecord; readonly error: unknown };

/**
 * Reads every stored attachment of an event before the event is written, so storage that fails never
 * leaves an event without its files (issue #1230). The files are held together, bounded by the size
 * Exchange allows one item.
 *
 * A damaged attachment is returned with its error. A failure of storage throws a
 * `StorageReadFailure`, and a cancelled run its abort reason.
 */
export async function read_event_attachments(
  ctx: TenantContext,
  attachments: readonly CalendarAttachmentRecord[],
): Promise<EventAttachmentRead[]> {
  const reads: EventAttachmentRead[] = [];
  for (const attachment of attachments) {
    get_active_abort_signal()?.throwIfAborted();
    try {
      const content = await read_content_to_restore(ctx, attachment.storage_key);
      assert_checksum(ctx, content, attachment.checksum, 'Attachment');
      reads.push({ attachment, content });
    } catch (err) {
      throw_if_storage_read_failed(err);
      reads.push({ attachment, error: err });
    }
  }
  return reads;
}
