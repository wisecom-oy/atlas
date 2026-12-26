import type {
  BackupProgressReporter,
  HeldOwnerLease,
  LatestReadableManifest,
  MailboxRef,
  ManifestObjectLockPolicy,
  NoSnapshotReason,
  ObjectLockRequest,
  OperationControlOptions,
  RetentionExtensionReport,
  TenantContext,
} from '@wisecom/atlas-types';
import type {
  BackupContainer,
  ContainerLoopNames,
  ContainerLoopSteps,
} from '@/services/backup/full-snapshot-container-loop';
import type { GraphAvailabilityProbe } from '@/services/shared/graph-traffic/graph-item-attribution';
import type { EntryChangeRules } from '@/services/backup/full-snapshot-entry-changes';
import type { FindUnlistedContainer } from '@/services/backup/full-snapshot-unlisted-containers';

/** The manifest fields the shared backup reads. */
export interface FullSnapshotManifestShape<E> {
  readonly snapshot_id: string;
  readonly entries: readonly E[];
}

/** The options a Contacts or Calendar backup shares. */
export interface FullSnapshotBackupOptions extends OperationControlOptions {
  /** Ignore stored delta links, re-read every container and write a snapshot of the result. */
  readonly force_full?: boolean | undefined;
  readonly object_lock_request?: ObjectLockRequest | undefined;
  /** CLI presenter hook; when absent the run reports progress nowhere. */
  readonly create_progress?:
    ((rows: { name: string; total_items: number }[]) => BackupProgressReporter) | undefined;
}

/** A backup result as both workloads shape it; the summary is the workload's own. */
export interface FullSnapshotBackupResult<M, S> {
  readonly mailbox_id: string;
  readonly snapshot: M | undefined;
  readonly object_lock?: ManifestObjectLockPolicy | undefined;
  readonly retention_extension?: RetentionExtensionReport | undefined;
  readonly interrupted: boolean;
  readonly summary: S;
}

/** What one run found and did, in workload-neutral names the workload turns into its summary. */
export interface FullSnapshotBackupTally<G> {
  /** Containers the run read. */
  readonly scanned: number;
  /** Listed containers the workload does not back up, such as read-only calendars. */
  readonly skipped: readonly G[];
  readonly changed: number;
  readonly removed: number;
  readonly objects_stored: number;
  readonly snapshot_created: boolean;
  /** Set only when a clean run created no snapshot. */
  readonly no_snapshot_reason: NoSnapshotReason | undefined;
  readonly warnings: string[];
  readonly attachments_skipped: number;
  readonly errors: string[];
  /** False when any item failed or any attachment was skipped. */
  readonly healthy: boolean;
  /** Newer manifests that could not be read, by key. */
  readonly unreadable_keys: readonly string[];
}

/** The parts of a delta cursor the shared run reads and writes. */
export interface FullSnapshotCursorFields {
  readonly mailbox_id: string;
  readonly links: Record<string, string>;
  readonly updated_at: string;
  readonly head_snapshot_id: string | undefined;
}

/** Where a workload keeps its manifests and delta cursor. */
export interface FullSnapshotBackupStore<M, K> {
  readonly load_cursor: (ctx: TenantContext, mailbox_id: string) => Promise<K | undefined>;
  /** The per-container delta links a cursor holds. */
  readonly links_of: (cursor: K) => Readonly<Record<string, string>> | undefined;
  readonly snapshot_id_of: (cursor: K) => string | undefined;
  readonly build_cursor: (fields: FullSnapshotCursorFields) => K;
  readonly save_cursor: (ctx: TenantContext, cursor: K) => Promise<void>;
  readonly find_latest: (
    ctx: TenantContext,
    mailbox_id: string,
  ) => Promise<LatestReadableManifest<M>>;
  readonly save_manifest: (ctx: TenantContext, manifest: M, lease: HeldOwnerLease) => Promise<void>;
}

/** The fields a new manifest is assembled from. */
export interface FullSnapshotManifestInput<E, R> {
  readonly tenant_id: string;
  readonly mailbox_id: string;
  readonly snapshot_id: string;
  readonly created_at: Date;
  readonly containers: readonly R[];
  readonly entries: readonly E[];
  readonly object_lock: ManifestObjectLockPolicy | undefined;
}

/** How a workload lists its containers and records them in a manifest. */
export interface FullSnapshotContainers<M, G, R> {
  readonly list: (tenant_id: string, mailbox_id: string) => Promise<readonly G[]>;
  /**
   * Reads a container the previous snapshot holds that the listing left out, so its items are
   * only recorded as removed once Graph confirms it gone. Omitted, the listing is believed.
   */
  readonly find_unlisted?: FindUnlistedContainer<G> | undefined;
  /**
   * Whether the run reads a listed container. `in_previous_snapshot` tells a container the
   * previous snapshot records from one the run would back up for the first time. Omitted, every
   * listed container is read.
   */
  readonly is_backed_up?: ((container: G, in_previous_snapshot: boolean) => boolean) | undefined;
  /** The container's name in the progress rows. */
  readonly progress_label: (container: G) => string;
  readonly record_of: (container: G) => R;
  readonly container_records_of: (manifest: M) => readonly R[];
  /** The container id a manifest record describes. */
  readonly record_id_of: (record: R) => string;
}

/** The run-scoped values a workload's container sync needs. */
export interface FullSnapshotSyncRun {
  readonly ctx: TenantContext;
  readonly tenant_id: string;
  readonly mailbox_id: string;
  readonly should_interrupt: () => boolean;
}

/**
 * How one mailbox workload's full snapshots are backed up. Contacts and Calendar differ in names,
 * in how a container is synced and an entry compared, and in Calendar's read-only calendars,
 * schedule-field refreshes and skipped attachments; each of those has a default that is Contacts'.
 */
export interface FullSnapshotBackupTarget<
  M extends FullSnapshotManifestShape<E>,
  E,
  G extends BackupContainer,
  R,
  K,
  S,
> {
  readonly names: ContainerLoopNames;
  /** Tells one item that keeps failing from an outage of the mailbox. Omitted, both end the run. */
  readonly probe_of?: ((mailbox: MailboxRef) => GraphAvailabilityProbe | undefined) | undefined;
  readonly store: FullSnapshotBackupStore<M, K>;
  readonly containers: FullSnapshotContainers<M, G, R>;
  readonly entry_changes: EntryChangeRules<E>;
  /** The key a mailbox's snapshot manifest is stored at. */
  readonly manifest_key: (mailbox_id: string, snapshot_id: string) => string;
  /** Every content key one entry references: its body and its attachments or photo. */
  readonly content_keys_of: (entry: E) => readonly (string | undefined)[];
  /** Builds the per-container loop steps for one run. */
  readonly build_loop_steps: (run: FullSnapshotSyncRun) => ContainerLoopSteps<G, E>;
  readonly new_snapshot_id: (now_ms: number) => string;
  readonly build_manifest: (input: FullSnapshotManifestInput<E, R>) => M;
  readonly summarize: (tally: FullSnapshotBackupTally<G>) => S;
  readonly empty_summary: () => S;
}
