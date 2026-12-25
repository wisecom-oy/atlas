/**
 * Folds the events of a message delta round into one final state per message ID.
 *
 * Graph can list the same message more than once in a round, on one page or across pages, and a
 * message can be changed, or removed and added again, while the round is read. The round keeps the
 * last event per ID in delta order. A repeat is handed over for download only when it is a newer
 * copy than the one handed over before (issue #1143), so an identical one never costs a second MIME
 * download or a second manifest entry (issue #894).
 */

import { createHash } from 'node:crypto';
import type { MailMessage } from '@wisecom/atlas-types';
import type { GraphDeltaMessage } from '@/adapters/graph-delta-message-mapper';
import { graph_message_to_mail_message } from '@/adapters/graph-delta-message-mapper';

/**
 * What one `fetch_delta` call has already reported. An invalid delta link can be rejected after
 * earlier pages were handed to `on_page`, so the full re-enumeration that follows must neither hand
 * those messages over again nor drop the removals those pages carried (issue #642).
 */
export interface DeltaHandover {
  /** IDs whose last event so far is a removal, in the order they were first removed. */
  readonly removed_ids: Set<string>;
  readonly handed_over: Map<string, ListedCopy>;
}

/** What tells one listed copy of a message from another. */
export interface ListedCopy {
  /** `lastModifiedDateTime` in milliseconds; NaN when the item did not carry it. */
  readonly modified_at: number;
  readonly payload_digest: string;
}

/** Returns an empty handover for a new `fetch_delta` call. */
export function create_delta_handover(): DeltaHandover {
  return { removed_ids: new Set(), handed_over: new Map() };
}

/**
 * Applies one page's items to the round and returns the messages to hand over from it.
 *
 * `seen` holds the copy of every message already handed over in this round and gains the page's.
 * A message the page removes after listing it live is dropped from the page before download.
 */
export function apply_delta_page_events(
  items: readonly GraphDeltaMessage[],
  removed_ids: Set<string>,
  seen: Map<string, ListedCopy>,
): MailMessage[] {
  const page = new Map<string, MailMessage>();
  for (const item of items) {
    if (!item.id) continue;
    if (item['@removed']) record_removal(item.id, page, removed_ids, seen);
    else record_live_message(item, item.id, page, removed_ids, seen);
  }
  return [...page.values()];
}

/** Records a removal; a message still waiting on this page is taken back off it. */
function record_removal(
  id: string,
  page: Map<string, MailMessage>,
  removed_ids: Set<string>,
  seen: Map<string, ListedCopy>,
): void {
  removed_ids.add(id);
  if (!page.delete(id)) return;
  seen.delete(id);
}

/** Records a live message, queueing it unless this round already handed over a copy as new. */
function record_live_message(
  item: GraphDeltaMessage,
  id: string,
  page: Map<string, MailMessage>,
  removed_ids: Set<string>,
  seen: Map<string, ListedCopy>,
): void {
  removed_ids.delete(id);
  const message = graph_message_to_mail_message(item);
  const copy = {
    modified_at: Date.parse(String(item['lastModifiedDateTime'])),
    payload_digest: createHash('sha256').update(message.raw_body).digest('base64url'),
  };
  const earlier = seen.get(id);
  if (earlier !== undefined && !is_newer_copy(copy, earlier)) return;
  seen.set(id, copy);
  page.set(id, message);
}

/**
 * Whether a copy listed after `earlier` replaces it: it was modified later, or the times do not
 * tell, since Graph gives them in whole seconds, and its content differs.
 */
function is_newer_copy(copy: ListedCopy, earlier: ListedCopy): boolean {
  if (copy.modified_at > earlier.modified_at) return true;
  if (copy.modified_at < earlier.modified_at) return false;
  return copy.payload_digest !== earlier.payload_digest;
}
