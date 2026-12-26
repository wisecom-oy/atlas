import type { HeldOwnerLease, TenantContext } from '@wisecom/atlas-types';
import type {
  FullSnapshotBackupOptions,
  FullSnapshotBackupTarget,
  FullSnapshotManifestShape,
} from '@/services/backup/full-snapshot-backup-target';
import type { BackupContainer } from '@/services/backup/full-snapshot-container-loop';
import type { RetentionExtension } from '@/services/shared/object-lock/run-object-lock';
import {
  extend_snapshot_retention,
  type ReferencedKeys,
  type ReferencedSnapshot,
  type RetentionExtensionOutcome,
} from '@/services/shared/retention-extension/extend-snapshot-retention';

/** The run whose newest snapshot is locked, and the manifests before and after it. */
export interface FullSnapshotRetentionRun<M> {
  readonly ctx: TenantContext;
  readonly lease: HeldOwnerLease;
  readonly mailbox_id: string;
  readonly options: FullSnapshotBackupOptions;
  readonly extension: RetentionExtension | undefined;
  /** The manifest the run wrote; undefined when it wrote none. */
  readonly written: M | undefined;
  readonly previous: M | undefined;
}

/**
 * Locks what the mailbox's newest snapshot reuses until the run's retain-until instant. Undefined
 * when the run did not ask for it.
 */
export async function extend_full_snapshot_retention<
  M extends FullSnapshotManifestShape<E>,
  E,
  G extends BackupContainer,
  R,
  K,
  S,
>(
  target: FullSnapshotBackupTarget<M, E, G, R, K, S>,
  run: FullSnapshotRetentionRun<M>,
): Promise<RetentionExtensionOutcome | undefined> {
  const { ctx, lease, mailbox_id, options, extension } = run;
  if (extension === undefined) return undefined;
  return extend_snapshot_retention(
    {
      ctx,
      lease,
      owner: { workload: target.names.workload, owner_id: mailbox_id },
      extension,
      force_full: options.force_full === true,
      should_interrupt: () =>
        options.should_interrupt?.() === true || options.abort_signal?.aborted === true,
    },
    referenced_snapshot(target, run),
  );
}

/** Each manifest lists every item its snapshot holds, so the newest one names all there is. */
function referenced_snapshot<
  M extends FullSnapshotManifestShape<E>,
  E,
  G extends BackupContainer,
  R,
  K,
  S,
>(
  target: FullSnapshotBackupTarget<M, E, G, R, K, S>,
  { mailbox_id, written, previous }: FullSnapshotRetentionRun<M>,
): ReferencedSnapshot | undefined {
  const newest = written ?? previous;
  if (newest === undefined) return undefined;
  const content_of = (manifest: M | undefined): (string | undefined)[] =>
    (manifest?.entries ?? []).flatMap((entry) => target.content_keys_of(entry));
  return {
    snapshot_id: newest.snapshot_id,
    previous_snapshot_id: previous?.snapshot_id,
    documents: async () => [target.manifest_key(mailbox_id, newest.snapshot_id)],
    content: async () => content_of(newest),
    added_content: async (): Promise<ReferencedKeys> => {
      const known = new Set(content_of(previous));
      return content_of(newest).filter((key) => !known.has(key));
    },
  };
}
