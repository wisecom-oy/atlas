import type { HeldOwnerLease, QuarantinedObjectKind, TenantContext } from '@wisecom/atlas-types';
import type { QuarantineTarget } from '@/services/quarantine/stored-object-quarantine';
import type { FullSnapshotWorkload } from '@/services/shared/full-snapshot/full-snapshot-manifest-store';

/** Where one mailbox workload with full snapshots keeps its manifests and delta cursor. */
export interface FullSnapshotQuarantineLayout {
  /** The workload, as its keys and the mailbox's lease name it. */
  readonly workload: FullSnapshotWorkload;
  /** Workload name for operator-facing messages, e.g. `Calendar`. */
  readonly label: string;
  readonly manifest_key: (mailbox_id: string, snapshot_id: string) => string;
  readonly delta_cursor_key: (mailbox_id: string) => string;
}

/** The manifest repository calls a quarantine makes; Contacts and Calendar satisfy it. */
export interface FullSnapshotQuarantineManifests {
  read_manifest_at(ctx: TenantContext, storage_key: string): Promise<unknown>;
  forget_snapshot_summary(
    ctx: TenantContext,
    mailbox_id: string,
    snapshot_id: string,
    lease?: HeldOwnerLease,
  ): Promise<void>;
}

/**
 * Builds the quarantine target for a Contacts or Calendar workload, which quarantines manifests
 * only (issue #631).
 *
 * Once a manifest has moved, the mailbox's delta cursor is removed and then the manifest's row in
 * the summary index (#727). The cursor's links may describe the snapshot just moved aside;
 * resuming them on top of an older manifest would drop every change between the two, so the next
 * backup reads every calendar or folder in full instead.
 */
export function full_snapshot_quarantine_target(
  layout: FullSnapshotQuarantineLayout,
  manifests: FullSnapshotQuarantineManifests,
): QuarantineTarget {
  const manifest_key = new RegExp(`^${layout.workload}/manifests/([^/]+)/([^/]+)\\.json$`);

  /** The mailbox and snapshot of a manifest key Atlas would write exactly as given, else undefined. */
  const parse = (storage_key: string): { mailbox: string; snapshot_id: string } | undefined => {
    const match = manifest_key.exec(storage_key);
    if (!match) return undefined;
    const [, mailbox = '', snapshot_id = ''] = match;
    try {
      return layout.manifest_key(mailbox, snapshot_id) === storage_key
        ? { mailbox, snapshot_id }
        : undefined;
    } catch {
      return undefined;
    }
  };

  return {
    workload: layout.label,
    lease_workload: layout.workload,
    accepts: `${layout.label} manifests`,
    kind_of: (key): QuarantinedObjectKind | undefined =>
      parse(key) === undefined ? undefined : 'manifest',
    read: (ctx, key): Promise<unknown> => manifests.read_manifest_at(ctx, key),
    after_move: async (ctx, key, lease): Promise<void> => {
      const parsed = parse(key);
      if (parsed === undefined) return;
      await ctx.storage.delete(layout.delta_cursor_key(parsed.mailbox));
      await manifests.forget_snapshot_summary(ctx, parsed.mailbox, parsed.snapshot_id, lease);
    },
  };
}
