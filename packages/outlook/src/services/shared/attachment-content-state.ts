import type { AttachmentEntry } from '@wisecom/atlas-types';

/**
 * What the backup holds for one attachment of a JSON-fallback message.
 *
 * - `stored`: an encrypted blob under `storage_key`.
 * - `empty`: the attachment has no bytes, so nothing was stored and nothing needs to be.
 * - `missing`: the attachment had content the backup did not capture.
 */
export type AttachmentContentState = 'stored' | 'empty' | 'missing';

/**
 * Classifies an attachment entry by what the backup holds for it. `verify`, `restore` and `save`
 * all read the state from here, so the three commands cannot disagree about an attachment with no
 * stored blob (issue #1073).
 *
 * An entry with a `storage_key` is stored. Without one, an entry marked `content_missing`, or one
 * whose recorded size is above 0 (written before the mark existed, such as a large attachment
 * skipped before v2.1.0), is missing. Anything else is a genuinely empty attachment.
 */
export function attachment_content_state(
  attachment: Pick<AttachmentEntry, 'storage_key' | 'size_bytes' | 'content_missing'>,
): AttachmentContentState {
  if (attachment.storage_key) return 'stored';
  if (attachment.content_missing === true || attachment.size_bytes > 0) return 'missing';
  return 'empty';
}
