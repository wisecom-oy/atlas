import type {
  BackupProgressReporter,
  HeldOwnerLease,
  LatestReadableManifest,
  ManifestObjectLockPolicy,
  TenantContext,
} from '@wisecom/atlas-types';
import { run_with_owner_lease } from '@/services/lease/run-with-owner-lease';
import { commit_full_snapshot } from '@/services/backup/full-snapshot-backup-commit';
import type {
  FullSnapshotBackupOptions,
  FullSnapshotBackupResult,
  FullSnapshotBackupStore,
  FullSnapshotBackupTarget,
  FullSnapshotContainers,
  FullSnapshotManifestShape,
} from '@/services/backup/full-snapshot-backup-target';
import {
  sync_full_snapshot_containers,
  type BackupContainer,
  type ContainerLoopNames,
  type ContainerLoopState,
} from '@/services/backup/full-snapshot-container-loop';
import type { FullSnapshotPorts } from '@/services/shared/full-snapshot/full-snapshot-ports';
import { normalize_owner_id } from '@/services/shared/identifier-normalization';
import { with_run_object_lock } from '@/services/shared/object-lock/manifest-object-lock';
import { apply_run_retention } from '@/services/shared/object-lock/run-object-lock';
import { run_cancellable_backup } from '@/services/shared/run-lifecycle/cancellable-run';
import {
  begin_operation_progress,
  finish_operation_progress,
} from '@/services/shared/run-lifecycle/operation-progress';
import { resumable_container_links } from '@/services/shared/snapshot-manifests/delta-cursor-binding';
import {
  open_owner_erasure,
  state_since_erasure,
} from '@/services/shared/snapshot-manifests/owner-erasure-record';
import { resolve_full_snapshot_progress } from '@/services/backup/full-snapshot-backup-progress';
import {
  confirm_unlisted_containers,
  merge_kept_entries,
} from '@/services/backup/full-snapshot-unlisted-containers';

/** One backup run: the mailbox, its lease, and the retention the run applied. */
interface BackupRun {
  readonly ctx: TenantContext;
  readonly lease: HeldOwnerLease;
  readonly tenant_id: string;
  readonly mailbox_id: string;
  readonly options: FullSnapshotBackupOptions;
  readonly object_lock: ManifestObjectLockPolicy | undefined;
}

/**
 * Decides which previous state a run may build on, by the link-trust rule status shares:
 * `resumable_container_links`. Links are only trusted while the cursor still describes the
 * previous manifest, since the links describe the state that manifest captured. A cursor bound to
 * a snapshot that was since deleted would skip the changes only that snapshot recorded (issue
 * #704). A damaged newer manifest counts as untrusted too: building on an older manifest with
 * those links would drop every change between the two, so the run reads every container in full
 * and writes a fresh snapshot (issue #631). A full run loads no cursor, so it resumes no link.
 */
function loop_state<M extends FullSnapshotManifestShape<E>, E, K>(
  links_of: (cursor: K) => Readonly<Record<string, string>> | undefined,
  snapshot_id_of: (cursor: K) => string | undefined,
  latest: LatestReadableManifest<M>,
  cursor: K | undefined,
): ContainerLoopState<E> {
  const links = resumable_container_links(
    cursor === undefined ? undefined : links_of(cursor),
    cursor === undefined ? undefined : snapshot_id_of(cursor),
    latest,
  );
  return {
    previous_entries: latest.manifest?.entries ?? [],
    read_links: links,
    kept_links: links,
  };
}

/** Splits the listed containers into those the run reads and those the workload skips. */
function partition_containers<M, G extends BackupContainer, R>(
  listed: readonly G[],
  previous: M | undefined,
  containers: FullSnapshotContainers<M, G, R>,
): { readonly read: readonly G[]; readonly skipped: readonly G[] } {
  const { is_backed_up } = containers;
  if (is_backed_up === undefined) return { read: listed, skipped: [] };
  const recorded = previous === undefined ? [] : containers.container_records_of(previous);
  const recorded_ids = new Set(recorded.map(containers.record_id_of));
  const is_read = (container: G): boolean =>
    is_backed_up(container, recorded_ids.has(container.id));
  return {
    read: listed.filter(is_read),
    skipped: listed.filter((container) => !is_read(container)),
  };
}

/**
 * Reads the previous manifest and the cursor a run may build on. A full run ignores the stored
 * links, so it does not read them: a damaged cursor then cannot stop the run that replaces it
 * (#991). A manifest from before an erasure of the mailbox is dropped with its cursor, because the
 * payloads its entries point at may be gone (issue #1154).
 */
async function load_starting_state<M extends FullSnapshotManifestShape<E>, E, K>(
  names: ContainerLoopNames,
  store: FullSnapshotBackupStore<M, K>,
  run: BackupRun,
): Promise<{ readonly latest: LatestReadableManifest<M>; readonly cursor: K | undefined }> {
  const { ctx, mailbox_id, options } = run;
  const cursor = options.force_full === true ? undefined : await store.load_cursor(ctx, mailbox_id);
  const latest = await store.find_latest(ctx, mailbox_id);
  const owner = { workload: names.workload, owner_id: mailbox_id };
  const erasure = await open_owner_erasure(ctx.storage, owner, run.lease);
  const binding = cursor && { snapshot_id: store.snapshot_id_of(cursor) };
  const since = state_since_erasure(erasure, latest, binding);
  return { latest: since.latest, cursor: since.cursor === undefined ? undefined : cursor };
}

async function run_backup<
  M extends FullSnapshotManifestShape<E>,
  E,
  G extends BackupContainer,
  R,
  K,
  S,
>(
  target: FullSnapshotBackupTarget<M, E, G, R, K, S>,
  run: BackupRun,
): Promise<FullSnapshotBackupResult<M, S>> {
  const { ctx, tenant_id, mailbox_id, options } = run;
  const { store, containers } = target;
  const { latest, cursor } = await load_starting_state<M, E, K>(target.names, store, run);
  const listed = await confirm_unlisted_containers(
    {
      tenant_id,
      mailbox_id,
      names: target.names,
      entry_keys: target.entry_changes,
      previous_entries: latest.manifest?.entries ?? [],
      find: containers.find_unlisted,
    },
    await containers.list(tenant_id, mailbox_id),
  );
  const { read, skipped } = partition_containers(listed.containers, latest.manifest, containers);
  const reporter: BackupProgressReporter = resolve_full_snapshot_progress(
    options,
    read,
    containers.progress_label,
  );
  const should_interrupt = (): boolean =>
    options.should_interrupt?.() === true || options.abort_signal?.aborted === true;
  const loop = await sync_full_snapshot_containers(
    {
      names: target.names,
      entry_keys: target.entry_changes,
      steps: target.build_loop_steps({ ctx, tenant_id, mailbox_id, should_interrupt }),
      should_interrupt,
    },
    read,
    loop_state<M, E, K>(store.links_of, store.snapshot_id_of, latest, cursor),
    options,
    reporter,
  );
  reporter.finish(read.length);
  return commit_full_snapshot(target, ctx, {
    lease: run.lease,
    tenant_id,
    mailbox_id,
    containers: read,
    skipped,
    kept_container_ids: listed.kept_container_ids,
    previous: latest.manifest,
    unreadable_keys: latest.unreadable_keys,
    loop: {
      ...loop,
      entries: merge_kept_entries(target.entry_changes, loop.entries, listed.kept_entries),
      errors: [...listed.errors, ...loop.errors],
      warnings: [...listed.warnings, ...loop.warnings],
    },
    options,
    object_lock: run.object_lock,
  });
}

/**
 * Backs up one mailbox's Contacts or Calendar as a full snapshot manifest. Each container keeps
 * its own delta link; a run that changes nothing writes no snapshot but still advances the cursor.
 * The run holds the mailbox's lease from before it reads the cursor until it ends.
 *
 * @throws OwnerBusyError when another operation holds the mailbox's backup.
 * @throws GraphUnavailableError or ThrottledError once a Graph call has spent its retry budget.
 *   The run starts no further Graph calls, commits what it finished, then rejects (issue #881).
 */
export async function backup_full_snapshot<
  M extends FullSnapshotManifestShape<E>,
  E,
  G extends BackupContainer,
  R,
  K,
  S,
>(
  ports: FullSnapshotPorts,
  target: FullSnapshotBackupTarget<M, E, G, R, K, S>,
  tenant_id: string,
  mailbox_id: string,
  options: FullSnapshotBackupOptions,
): Promise<FullSnapshotBackupResult<M, S>> {
  const { workload } = target.names;
  const mailbox = normalize_owner_id(mailbox_id);
  const cancelled = (): FullSnapshotBackupResult<M, S> => {
    finish_operation_progress(options, 'backup', workload, 0, 0, true);
    return {
      mailbox_id: mailbox,
      snapshot: undefined,
      interrupted: true,
      summary: target.empty_summary(),
    };
  };
  if (begin_operation_progress(options, 'backup', workload)) return cancelled();
  const tenant_ctx = await ports.tenant_factory.create(tenant_id);
  try {
    return await run_with_owner_lease(
      ports.leases,
      tenant_ctx,
      { workload, owner_id: mailbox, operation: 'backup' },
      async (lease) => {
        const retention = await apply_run_retention(tenant_ctx, options.object_lock_request);
        const result = await run_cancellable_backup(
          options,
          () =>
            run_backup(target, {
              ctx: retention.ctx,
              lease,
              tenant_id,
              mailbox_id: mailbox,
              options,
              object_lock: retention.object_lock,
            }),
          cancelled,
          target.probe_of?.({ tenant_id, mailbox_id: mailbox }),
        );
        // Reported whenever the run applied a policy, also when it wrote no snapshot (#987).
        return with_run_object_lock(result, retention.object_lock);
      },
    );
  } finally {
    tenant_ctx.destroy();
  }
}
