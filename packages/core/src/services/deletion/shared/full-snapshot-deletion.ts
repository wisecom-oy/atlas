import type { DeletionResult } from '@wisecom/atlas-types';
import {
  erase_leased_owner_scopes,
  run_owner_erasure,
  type LeasedDeletionPorts,
} from '@/services/deletion/shared/leased-owner-deletion';
import {
  delete_scopes,
  delete_snapshot_manifest,
  has_survivors,
  merge_deletion_results,
} from '@/services/deletion/shared/prefix-deleter';
import { normalize_owner_id } from '@/services/shared/identifier-normalization';
import type { FullSnapshotWorkload } from '@/services/shared/full-snapshot/full-snapshot-manifest-store';

/** Where one mailbox workload with full snapshots keeps a mailbox's objects. */
export interface FullSnapshotDeletionLayout {
  /** The workload, as the mailbox's lease names it. */
  readonly workload: FullSnapshotWorkload;
  /** Workload name for operator-facing messages, e.g. `Calendar`. */
  readonly label: string;
  /** Every prefix holding this mailbox's objects for the workload. */
  readonly mailbox_prefixes: (mailbox_id: string) => readonly string[];
  readonly manifest_key: (mailbox_id: string, snapshot_id: string) => string;
  readonly delta_cursor_key: (mailbox_id: string) => string;
}

/** Deletes all of a mailbox's backed-up data for the workload, under the mailbox's lease. */
export async function delete_full_snapshot_mailbox(
  ports: LeasedDeletionPorts,
  layout: FullSnapshotDeletionLayout,
  tenant_id: string,
  mailbox_id: string,
): Promise<DeletionResult> {
  const mailbox = normalize_owner_id(mailbox_id);
  const owner = { workload: layout.workload, owner_id: mailbox } as const;
  return run_owner_erasure(ports, tenant_id, owner, (storage, lease) =>
    erase_leased_owner_scopes(storage, lease, owner, layout.mailbox_prefixes(mailbox)),
  );
}

/**
 * Deletes one snapshot manifest, then the mailbox's delta cursor. Shared content objects are kept.
 * The cursor may point past the deleted run, so the next backup reads every calendar or folder in
 * full rather than skip what only that snapshot recorded (issue #704). A manifest Object Lock
 * retains is still the head, so its cursor stays too. The summary row is left for the readers to
 * drop: this runs without the tenant key, so it cannot rewrite the summary (see #727).
 */
export async function delete_full_snapshot(
  ports: LeasedDeletionPorts,
  layout: FullSnapshotDeletionLayout,
  tenant_id: string,
  mailbox_id: string,
  snapshot_id: string,
): Promise<DeletionResult> {
  const mailbox = normalize_owner_id(mailbox_id);
  const owner = { workload: layout.workload, owner_id: mailbox } as const;
  return run_owner_erasure(ports, tenant_id, owner, async (storage, lease) => {
    lease.assert_held();
    const manifest_result = await delete_snapshot_manifest(
      storage,
      layout.manifest_key(mailbox, snapshot_id),
      layout.label,
      snapshot_id,
    );
    if (has_survivors(manifest_result)) return manifest_result;
    const cursor_result = await delete_scopes(storage, [layout.delta_cursor_key(mailbox)]);
    return merge_deletion_results(manifest_result, cursor_result);
  });
}
