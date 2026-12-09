import type {
  OperationControlOptions,
  OwnerLeasePort,
  TenantContext,
  TenantContextFactory,
} from '@wisecom/atlas-types';
import type { FullSnapshotWorkload } from '@/services/shared/full-snapshot/full-snapshot-manifest-store';
import type { EntryIdSelector } from '@/services/shared/snapshot-manifests/entry-id-selection';

/** The ports every full-snapshot restore runs on: tenant contexts and the mailbox lease. */
export interface FullSnapshotRestorePorts {
  readonly tenant_factory: TenantContextFactory;
  readonly leases: OwnerLeasePort;
}

/** The options a Contacts or Calendar restore shares; each workload adds its own entry ID list. */
export interface FullSnapshotRestoreOptions extends OperationControlOptions {
  readonly snapshot_id: string;
  /** Mailbox to restore into. Defaults to the source mailbox. */
  readonly target_mailbox_id?: string | undefined;
}

/** One restore request: the source mailbox, its options, and the entry IDs it selected, if any. */
export interface FullSnapshotRestoreRequest {
  readonly tenant_id: string;
  readonly mailbox_id: string;
  readonly options: FullSnapshotRestoreOptions;
  /** Entry IDs to restore; `undefined` restores the whole snapshot. */
  readonly entry_ids: readonly string[] | undefined;
}

/** How one restore ended, in workload-neutral names the workload renames for its result. */
export interface FullSnapshotRestoreOutcome {
  readonly restored: number;
  /** Entries left alone because the target container already holds them. */
  readonly skipped: number;
  /** Calendars or contact folders created in the target mailbox. */
  readonly containers_created: number;
  readonly errors: string[];
  readonly interrupted: boolean;
  /** Requested entry IDs the snapshot does not hold while other IDs matched. */
  readonly unmatched_ids: string[];
}

/** Source containers (calendars or contact folders) mapped onto the target mailbox. */
export interface RestoreContainerMapping {
  /** Target container id keyed by source container id. */
  readonly target_by_source: ReadonlyMap<string, string>;
  readonly created: number;
  readonly errors: readonly string[];
}

/** Whether a per-entry write created the entry or left what the target already holds alone. */
export interface RestoreEntryOutcome {
  readonly status: 'skipped' | 'restored';
}

/** The mailbox one restore run writes into, with the manifest it restores from. */
export interface FullSnapshotRestoreRun<M> {
  readonly ctx: TenantContext;
  readonly tenant_id: string;
  readonly target_mailbox_id: string;
  readonly manifest: M;
}

/** The names a restore uses in progress events, the lease, and its messages. */
export interface FullSnapshotRestoreNames {
  readonly workload: FullSnapshotWorkload;
  /** Plural of the restored item, as listing errors name it: `events`, `contacts`. */
  readonly items: string;
  /** What holds the items in a mailbox: `calendar`, `folder`. */
  readonly container: string;
}

/**
 * The per-entry steps of one restore run, built once its manifest and target mailbox are known.
 * Each workload brings its own: how a target container is indexed and how an item is written.
 */
export interface FullSnapshotRestoreEntrySteps<E, X, O extends RestoreEntryOutcome> {
  /** The source container an entry was backed up from. */
  readonly container_of: (entry: E) => string;
  /** Lists and indexes what one target container already holds, in the terms restore skips by. */
  readonly list_existing: (container_id: string) => Promise<X>;
  /** Writes one entry into its target container, unless `existing` already holds it. */
  readonly restore_entry: (entry: E, container_id: string, existing: X) => Promise<O>;
  /** The entry as error lines name it, such as `Event "Standup" (evt-1)`. */
  readonly describe_entry: (entry: E) => string;
  /** One line per part a restored entry left out; none for a skipped or complete one. */
  readonly partial_error_lines: (entry: E, outcome: O) => string[];
}

/**
 * How one mailbox workload's full snapshots are restored. Contacts and Calendar differ in names,
 * in how source containers map onto the target, and in how one item is matched and written.
 */
export interface FullSnapshotRestoreTarget<
  M extends { readonly entries: readonly E[] },
  E,
  C,
  X,
  O extends RestoreEntryOutcome,
> {
  readonly names: FullSnapshotRestoreNames;
  /** How a requested entry ID is read from an entry, and the noun for selection errors. */
  readonly selector: EntryIdSelector<E>;
  /** Loads the snapshot's manifest; `undefined` when the mailbox has no such snapshot. */
  readonly find_manifest: (
    ctx: TenantContext,
    mailbox_id: string,
    snapshot_id: string,
  ) => Promise<M | undefined>;
  /** Every container the snapshot recorded. */
  readonly containers_of: (manifest: M) => readonly C[];
  /** The snapshot containers a selected-entry restore maps for `selected`. */
  readonly containers_holding: (containers: readonly C[], selected: readonly E[]) => readonly C[];
  /** Maps source containers onto the target mailbox, creating the missing ones. */
  readonly map_containers: (
    target_mailbox: { readonly tenant_id: string; readonly mailbox_id: string },
    containers: readonly C[],
  ) => Promise<RestoreContainerMapping>;
  /** Builds the per-entry steps for one run. */
  readonly build_entry_steps: (
    run: FullSnapshotRestoreRun<M>,
  ) => FullSnapshotRestoreEntrySteps<E, X, O>;
}
