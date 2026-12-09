import type { TenantContext } from '@wisecom/atlas-types';
import { NotFoundError } from '@wisecom/atlas-types';
import { run_with_owner_lease_when_writable } from '@/services/lease/run-with-owner-lease';
import { restore_full_snapshot_entries } from '@/services/restore/full-snapshot-restore-entry-loop';
import type {
  FullSnapshotRestoreOutcome,
  FullSnapshotRestoreRequest,
  FullSnapshotRestoreTarget,
  RestoreEntryOutcome,
} from '@/services/restore/full-snapshot-restore-target';
import type { FullSnapshotPorts } from '@/services/shared/full-snapshot/full-snapshot-ports';
import { normalize_owner_id } from '@/services/shared/identifier-normalization';
import {
  begin_operation_progress,
  finish_operation_progress,
} from '@/services/shared/run-lifecycle/operation-progress';
import { run_cancellable } from '@/services/shared/run-lifecycle/cancellable-run';
import { select_entries_by_id } from '@/services/shared/snapshot-manifests/entry-id-selection';
import { full_snapshot_target_ref } from '@/services/shared/full-snapshot/full-snapshot-mailbox-ref';

/** The manifest shape a full-snapshot restore reads: its entries, in snapshot order. */
type EntryManifest<E> = { readonly entries: readonly E[] };

/** The source and target mailboxes of one run, normalized, with the context it reads through. */
interface RestoreMailboxes {
  readonly ctx: TenantContext;
  readonly source_id: string;
  readonly target_id: string;
}

/** The outcome of a run cancelled before it restored anything. */
function interrupted_outcome(): FullSnapshotRestoreOutcome {
  return {
    restored: 0,
    skipped: 0,
    containers_created: 0,
    errors: [],
    interrupted: true,
    unmatched_ids: [],
  };
}

/**
 * The containers a restore maps onto the target: every container of the snapshot for a full
 * restore, as before entry IDs existed, and only those the workload says hold a selected entry
 * otherwise.
 */
function containers_to_map<M extends EntryManifest<E>, E, C, X, O extends RestoreEntryOutcome>(
  target: FullSnapshotRestoreTarget<M, E, C, X, O>,
  manifest: M,
  request: FullSnapshotRestoreRequest,
  selected: readonly E[],
): readonly C[] {
  const containers = target.containers_of(manifest);
  if (request.entry_ids === undefined) return containers;
  return target.containers_holding(containers, selected);
}

async function run_restore<M extends EntryManifest<E>, E, C, X, O extends RestoreEntryOutcome>(
  target: FullSnapshotRestoreTarget<M, E, C, X, O>,
  mailboxes: RestoreMailboxes,
  request: FullSnapshotRestoreRequest,
): Promise<FullSnapshotRestoreOutcome> {
  const { ctx, source_id, target_id } = mailboxes;
  const { options, tenant_id } = request;
  const { workload } = target.names;
  const manifest = await target.find_manifest(ctx, source_id, options.snapshot_id);
  if (manifest === undefined) {
    throw new NotFoundError(
      `No ${workload} snapshot ${options.snapshot_id} found for this mailbox`,
    );
  }
  // Matched against the manifest alone, so a selection that matches nothing fails before Graph.
  const selection = select_entries_by_id(manifest.entries, request.entry_ids, target.selector);

  const mapping = await target.map_containers(
    full_snapshot_target_ref({ tenant_id, target_mailbox_id: target_id }),
    containers_to_map(target, manifest, request, selection.entries),
  );
  const loop = await restore_full_snapshot_entries(
    target.names,
    target.build_entry_steps({ ctx, tenant_id, target_mailbox_id: target_id, manifest }),
    selection.entries,
    mapping.target_by_source,
    options,
  );
  const interrupted = finish_operation_progress(
    options,
    'restore',
    workload,
    loop.processed,
    selection.entries.length,
    loop.interrupted,
  );

  return {
    restored: loop.restored,
    skipped: loop.skipped,
    containers_created: mapping.created,
    errors: [...mapping.errors, ...loop.errors],
    interrupted,
    unmatched_ids: selection.unmatched_ids,
  };
}

/**
 * Restores a Contacts or Calendar snapshot into the source mailbox or a target mailbox, under the
 * source mailbox's lease when the credentials can write it. Existing items are never overwritten:
 * an entry the target already holds is skipped. A run cancelled at any point resolves with
 * `interrupted: true`.
 *
 * @throws NotFoundError when the mailbox has no such snapshot, or the entry IDs select nothing.
 */
export async function restore_full_snapshot<
  M extends EntryManifest<E>,
  E,
  C,
  X,
  O extends RestoreEntryOutcome,
>(
  ports: FullSnapshotPorts,
  target: FullSnapshotRestoreTarget<M, E, C, X, O>,
  request: FullSnapshotRestoreRequest,
): Promise<FullSnapshotRestoreOutcome> {
  const { options, tenant_id, mailbox_id } = request;
  const { workload } = target.names;
  const source_id = normalize_owner_id(mailbox_id);
  const target_id = normalize_owner_id(options.target_mailbox_id ?? mailbox_id);
  const cancelled = (): FullSnapshotRestoreOutcome => {
    finish_operation_progress(options, 'restore', workload, 0, 0, true);
    return interrupted_outcome();
  };
  if (begin_operation_progress(options, 'restore', workload)) return cancelled();

  const tenant_ctx = await ports.tenant_factory.create_readonly(tenant_id);
  try {
    const scope = { workload, owner_id: source_id, operation: 'restore' } as const;
    return await run_with_owner_lease_when_writable(ports.leases, tenant_ctx, scope, (ctx) =>
      run_cancellable(
        options,
        () => run_restore(target, { ctx, source_id, target_id }, request),
        cancelled,
      ),
    );
  } finally {
    tenant_ctx.destroy();
  }
}
