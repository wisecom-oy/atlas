import type { LatestReadableManifest, MailboxDeltaCursor, Manifest } from '@wisecom/atlas-types';
import { cursor_describes_head } from '@wisecom/atlas-core/services/shared/snapshot-manifests/delta-cursor-binding';
import {
  state_since_erasure,
  type OwnerErasure,
} from '@wisecom/atlas-core/services/shared/snapshot-manifests/owner-erasure-record';

/** The head and folder links a run or status peek starts from. */
export interface ResumableMailboxState {
  /** The head manifest; undefined when an erasure of the mailbox covered it. */
  readonly previous: Manifest | undefined;
  readonly saved_links: Record<string, string>;
  /** The newest manifest dates from before an erasure, so nothing stored is built on. */
  readonly starts_over: boolean;
}

/**
 * Applies the link rule below to what an erasure of the mailbox left to build on. A head from
 * before the erasure supplies no links, and nor does a cursor bound to one: the manifests that
 * recorded what came before those links are gone (issue #1154). Only a mailbox that has no cursor
 * at all falls back to `legacy_links`.
 */
export function resume_since_erasure(
  erasure: OwnerErasure,
  latest: LatestReadableManifest<Manifest>,
  cursor: MailboxDeltaCursor | undefined,
  legacy_links: (head: Manifest | undefined) => Record<string, string>,
): ResumableMailboxState {
  const since = state_since_erasure(erasure, latest, cursor);
  const previous = since.latest.manifest;
  const cursor_dropped = cursor !== undefined && since.cursor === undefined;
  return {
    previous,
    saved_links: cursor_dropped ? {} : resumable_delta_links(cursor, previous, legacy_links),
    starts_over: since.starts_over,
  };
}

/**
 * Picks the folder delta links a run or status peek may resume from.
 *
 * The cursor's links are used while the cursor still describes the head manifest. A cursor that
 * outlived its snapshot, through `delete -s`, `delete -m` or quarantine, yields no links, so every
 * folder is read in full (issues #703, #704). A mailbox with no cursor was last backed up before
 * #370 and keeps its links in the head manifest; `legacy_links` reads them.
 */
export function resumable_delta_links(
  cursor: MailboxDeltaCursor | undefined,
  head: Manifest | undefined,
  legacy_links: (head: Manifest | undefined) => Record<string, string>,
): Record<string, string> {
  if (cursor === undefined) return legacy_links(head);
  return cursor_describes_head(cursor.snapshot_id, head?.snapshot_id) ? cursor.delta_links : {};
}
