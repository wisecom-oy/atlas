import type {
  BackupSyncMode,
  HeldOwnerLease,
  MailboxDeltaCursorRepository,
  Manifest,
  ManifestRepository,
  Snapshot,
  TenantContext,
} from '@wisecom/atlas-types';
import { open_owner_erasure } from '@wisecom/atlas-core/services/shared/snapshot-manifests/owner-erasure-record';
import {
  mark_snapshot_completed,
  resolve_saved_delta_links,
  resolve_sync_mode,
} from '@/services/backup/snapshot-manifest-builder';
import { resume_since_erasure } from '@/services/shared/resumable-delta-links';

export interface MailboxResumeState {
  /** The head manifest, for the stale-delta safeguard and the quiet-run decision. */
  readonly previous: Manifest | undefined;
  readonly saved_links: Record<string, string>;
  readonly previous_entry_count: number;
  /** Full reads of earlier runs still to be compared with the chain, as the cursor holds them. */
  readonly uncompared_full_reads: Readonly<Record<string, string>>;
  readonly mode: BackupSyncMode;
  /** Manifests newer than `previous` that could not be read, reported with the run. */
  readonly unreadable_keys: string[];
  /** Whether an erasure covers the newest manifest; absent when a full run did not look. */
  readonly starts_over?: boolean | undefined;
}

/**
 * Reads where the last run left off.
 *
 * Delta links live in the cursor as of #370. A mailbox last backed up by an older release has
 * no cursor, so the head manifest's links are the fallback and the first run after the upgrade
 * resumes instead of re-enumerating the whole mailbox.
 *
 * A damaged head manifest no longer stops the mailbox's backups (issue #631). The newest readable
 * manifest stands in for it, which is safe because an Outlook manifest holds only its own run's
 * changes: nothing is built on the head's entries, and an older `total_objects` only makes the
 * stale-delta safeguard more willing to re-read.
 *
 * The cursor's links are resumed only while the cursor names the head as its snapshot. A cursor
 * left behind by a deleted or quarantined snapshot, or by `delete -m`, would skip every change that
 * snapshot recorded, so the run reads every folder in full instead (issues #703, #704).
 * A head or cursor from before an erasure of the mailbox supplies no links either (issue #1154),
 * and nor does a chain with missing snapshots, which only a full read makes up for (issue #1217).
 */
export async function resolve_resume_state(
  deps: MailboxRunPersistence,
  ctx: TenantContext,
  lease: HeldOwnerLease,
  owner_id: string,
  force_full: boolean,
  missing_snapshot_ids: readonly string[] = [],
): Promise<MailboxResumeState> {
  if (force_full) return full_read_state(true, []);

  const latest = await deps.manifests.find_latest_readable(ctx, owner_id);
  const cursor = await deps.cursors.load(ctx, owner_id);
  const erasure = await open_owner_erasure(ctx.storage, { workload: 'outlook', owner_id }, lease);
  const { previous, saved_links, starts_over } = resume_since_erasure(
    erasure,
    latest,
    cursor,
    resolve_saved_delta_links,
  );
  if (missing_snapshot_ids.length > 0 && !starts_over) {
    return { ...full_read_state(false, latest.unreadable_keys), starts_over };
  }

  return {
    previous,
    saved_links,
    previous_entry_count: previous?.total_objects ?? 0,
    // Without a link to resume, every folder is read in full again.
    uncompared_full_reads:
      (Object.keys(saved_links).length > 0 && cursor?.uncompared_full_reads) || {},
    mode: resolve_sync_mode(false, saved_links),
    unreadable_keys: latest.unreadable_keys,
    starts_over,
  };
}

/** The state of a run that reads every folder in full and compares itself with no head. */
function full_read_state(force_full: boolean, unreadable_keys: string[]): MailboxResumeState {
  return {
    previous: undefined,
    saved_links: {},
    previous_entry_count: 0,
    uncompared_full_reads: {},
    mode: resolve_sync_mode(force_full, {}),
    unreadable_keys,
  };
}

export interface MailboxRunPersistence {
  readonly manifests: ManifestRepository;
  readonly cursors: MailboxDeltaCursorRepository;
}

/** What a finished run commits: its manifest and snapshot, against the head it started from. */
export interface MailboxRunCommit {
  readonly manifest: Manifest;
  readonly snapshot: Snapshot;
  readonly previous: Manifest | undefined;
  readonly object_count: number;
  /** Full reads the next run still has to compare with the chain. */
  readonly uncompared_full_reads: Readonly<Record<string, string>>;
}

export interface MailboxRunOutcome {
  /** The snapshot to report: the one written, or the head a quiet run left in place. */
  readonly snapshot: Snapshot;
  /** False when the run captured nothing and the mailbox already had a snapshot. */
  readonly wrote_snapshot: boolean;
}

/**
 * Whether a run writes a snapshot: it captured an entry or recorded a removal, or the mailbox has
 * none yet. A run whose only change was a deletion is not quiet: its removals exist only in its
 * manifest (issue #512).
 */
export function run_writes_snapshot(manifest: Manifest, previous: Manifest | undefined): boolean {
  const captured_change =
    manifest.entries.length > 0 || (manifest.removed_object_ids?.length ?? 0) > 0;
  return captured_change || previous === undefined;
}

/**
 * Writes what a completed mailbox run produced: the snapshot manifest, then the delta cursor.
 *
 * A run that captured nothing has nothing to snapshot. Writing one anyway added a manifest
 * object per quiet run forever, only to carry the delta links, and a snapshot is immutable once
 * written so the head could not be rewritten instead. The links live in the cursor now, which
 * the run overwrites, the way the drive providers have always done it (issue #370).
 *
 * `object_count` is the message count of the snapshot reported, written or left in place, which
 * `count_run_objects` computes before the write (issue #711).
 *
 * The cursor is saved after the manifest, never before. A cursor that lands first tells the next
 * run to skip changes no manifest recorded, which is what #339 was.
 *
 * Each write is preceded by a lease check, so a run that lost the mailbox to another operation
 * commits nothing (issue #623).
 */
export async function persist_mailbox_run(
  deps: MailboxRunPersistence,
  ctx: TenantContext,
  lease: HeldOwnerLease,
  commit: MailboxRunCommit,
): Promise<MailboxRunOutcome> {
  const { manifest, snapshot, previous, object_count, uncompared_full_reads } = commit;
  const wrote_snapshot = run_writes_snapshot(manifest, previous);
  if (wrote_snapshot) {
    lease.assert_held();
    await deps.manifests.save(ctx, manifest, lease);
  }

  // A run with no previous manifest always writes, so `previous` is set on the quiet branch.
  const head_snapshot_id =
    wrote_snapshot || !previous ? manifest.snapshot_id : previous.snapshot_id;
  lease.assert_held();
  await deps.cursors.save(ctx, {
    owner_id: manifest.owner_id,
    delta_links: manifest.delta_links,
    updated_at: new Date().toISOString(),
    snapshot_id: head_snapshot_id,
    ...(Object.keys(uncompared_full_reads).length > 0 && { uncompared_full_reads }),
  });

  return {
    snapshot: mark_snapshot_completed(
      wrote_snapshot ? snapshot : { ...snapshot, id: head_snapshot_id },
      object_count,
    ),
    wrote_snapshot,
  };
}
