import { timingSafeEqual } from 'node:crypto';
import { stream_sha256_from_storage } from '@wisecom/atlas-core/services/shared/object-streaming/stream-decrypt';
import {
  restart_broken_stream,
  StoredObjectChecker,
  type StoredObjectStatus,
} from '@wisecom/atlas-core/services/verification/stored-object-checker';
import { normalize_owner_id } from '@wisecom/atlas-core/services/shared/identifier-normalization';
import {
  begin_operation_progress,
  emit_operation_progress,
  finish_operation_progress,
} from '@wisecom/atlas-core/services/shared/run-lifecycle/operation-progress';
import type {
  ChainReadReport,
  ReadableVersionIndexListing,
  TenantContext,
  TenantContextFactory,
  VerificationFailure,
  VerificationOptions,
} from '@wisecom/atlas-types';
import { with_unreadable_keys } from '@wisecom/atlas-core/services/shared/stored-objects/unreadable-object-report';
import type { DriveFileVersionIndexView, DriveManifestEntry, DriveWorkload } from '@/drive-ports';
import { is_file_entry, records_file_content } from '@/shared/manifest-entries/entry-kind';
import {
  load_drive_chain_entries,
  type DriveChainEntryRow,
  type DriveChainManifest,
  type DriveManifestLookup,
} from '@/shared/snapshot-chain/manifest-chain';

/** Both providers declare this shape; the shared flow builds it once. */
export interface DriveVerificationResult extends Pick<ChainReadReport, 'chain_unverified'> {
  readonly snapshot_id: string;
  readonly total_checked: number;
  readonly passed: number;
  readonly failed_file_ids: string[];
  /** The files in `failed_file_ids` with the reason for each. */
  readonly failures?: VerificationFailure[] | undefined;
  readonly index_issues: string[];
  readonly interrupted: boolean;
  /** Damaged manifests outside the chain and damaged version index objects, by key (issue #631). */
  readonly unreadable_keys?: string[] | undefined;
}

/** What a provider supplies to the shared verification flow. */
export interface DriveVerifyDeps<TManifest extends DriveChainManifest> {
  readonly workload: DriveWorkload;
  readonly tenant_factory: TenantContextFactory;
  readonly manifests: DriveManifestLookup<TManifest>;
  /**
   * Version index rows for the owning segment of the resolved manifest. The segment is named
   * after what it owns in each provider, so the provider reads it off its own manifest.
   */
  readonly list_indexes: (
    ctx: TenantContext,
    manifest: TManifest,
  ) => Promise<ReadableVersionIndexListing<DriveFileVersionIndexView>>;
}

/** Running totals of one verification pass over a snapshot chain's entries. */
interface ChainVerificationTally {
  readonly failures: VerificationFailure[];
  readonly index_issues: string[];
  total_checked: number;
  processed: number;
}

/** What a verification pass reads besides the entries: the tenant, its checker, the workload and the options. */
interface ChainVerificationScope {
  readonly ctx: TenantContext;
  readonly checker: StoredObjectChecker;
  readonly workload: DriveWorkload;
  readonly options: VerificationOptions;
}

/** Checks a snapshot's content blobs against manifest checksums, plus its per-file index rows. */
export async function verify_drive_snapshot<TManifest extends DriveChainManifest>(
  deps: DriveVerifyDeps<TManifest>,
  tenant_id: string,
  owner_id: string,
  snapshot_id: string,
  options: VerificationOptions = {},
): Promise<DriveVerificationResult> {
  const { workload } = deps;
  owner_id = normalize_owner_id(owner_id);
  if (begin_operation_progress(options, 'verify', workload)) {
    finish_operation_progress(options, 'verify', workload, 0, 0);
    return build_interrupted_before_start_result(snapshot_id);
  }
  const ctx = await deps.tenant_factory.create_readonly(tenant_id);
  try {
    // The chain, not the single manifest: a snapshot inherits every file that last changed in an
    // earlier run, and verifying only the target would report those as checked when they were
    // never looked at (issue #173).
    const chain = await load_drive_chain_entries(deps.manifests, ctx, owner_id, snapshot_id);
    const { manifest, entries, unreadable_keys } = chain;
    // One read of the owning segment's merged version index instead of one lookup per entry: the
    // index is a handful of per-run objects since issue #161.
    const index_listing = await deps.list_indexes(ctx, manifest);
    const tally = await verify_chain_entries(
      { ctx, checker: new StoredObjectChecker(ctx), workload, options },
      entries,
      index_listing,
    );
    const interrupted = finish_operation_progress(
      options,
      'verify',
      workload,
      tally.processed,
      entries.length,
      tally.processed < entries.length,
    );
    const result = {
      ...build_verification_result(snapshot_id, tally, interrupted),
      ...chain.chain_report,
    };
    return with_unreadable_keys(result, [...unreadable_keys, ...index_listing.unreadable_keys]);
  } finally {
    ctx.destroy();
  }
}

/** The result of a run that was interrupted before it read anything. */
function build_interrupted_before_start_result(snapshot_id: string): DriveVerificationResult {
  return {
    snapshot_id,
    total_checked: 0,
    passed: 0,
    failed_file_ids: [],
    failures: [],
    index_issues: [],
    interrupted: true,
  };
}

/** The result of a run that reached the end of its pass, interrupted or not. */
function build_verification_result(
  snapshot_id: string,
  tally: ChainVerificationTally,
  interrupted: boolean,
): DriveVerificationResult {
  return {
    snapshot_id,
    total_checked: tally.total_checked,
    passed: tally.total_checked - tally.failures.length,
    failed_file_ids: tally.failures.map((failure) => failure.id),
    failures: tally.failures,
    index_issues: tally.index_issues,
    interrupted,
  };
}

/**
 * Checks every chain entry's index row and blob in order, emitting progress after each, until the
 * entries run out or the caller asks to stop.
 */
async function verify_chain_entries(
  scope: ChainVerificationScope,
  entries: readonly DriveChainEntryRow[],
  index_listing: ReadableVersionIndexListing<DriveFileVersionIndexView>,
): Promise<ChainVerificationTally> {
  const { workload, options } = scope;
  const tally: ChainVerificationTally = {
    failures: [],
    index_issues: [],
    total_checked: 0,
    processed: 0,
  };
  const indexes_by_file = new Map(index_listing.indexes.map((idx) => [idx.file_id, idx]));
  for (const key of index_listing.unreadable_keys) {
    tally.index_issues.push(`version index ${key} could not be read; its rows are not checked`);
  }
  emit_operation_progress(options, {
    operation: 'verify',
    workload,
    phase: 'processing',
    processed: 0,
    total: entries.length,
  });

  for (const row of entries) {
    if (options.should_interrupt?.() === true) break;
    record_missing_index_version(indexes_by_file.get(row.entry.file_id), row, tally.index_issues);
    await check_entry_blob(scope, row.entry, tally);
    tally.processed++;
    emit_operation_progress(options, {
      operation: 'verify',
      workload,
      phase: 'processing',
      processed: tally.processed,
      total: entries.length,
      current: row.entry.file_name,
    });
  }
  return tally;
}

/** Adds an index issue when an entry that records file content has no version row for it. */
function record_missing_index_version(
  idx: DriveFileVersionIndexView | undefined,
  { snapshot_id: source_snapshot, entry }: DriveChainEntryRow,
  index_issues: string[],
): void {
  // Against the snapshot that recorded the entry, not the one being verified: a carried-over
  // file has its index row under the older snapshot.
  const has_version = idx?.versions.some((v) => v.snapshot_id === source_snapshot);
  // Folder entries and sharing-only changes start no version row, so none is owed.
  if (!has_version && records_file_content(entry)) {
    index_issues.push(
      `missing index version for file ${entry.file_id} snapshot ${source_snapshot}`,
    );
  }
}

/** Counts an entry that claims a blob as checked, and as failed when its blob fails the check. */
async function check_entry_blob(
  { ctx, checker, options }: ChainVerificationScope,
  entry: DriveManifestEntry,
  tally: ChainVerificationTally,
): Promise<void> {
  if (!entry_claims_blob(entry)) return;
  tally.total_checked++;
  const status = await checker.check(entry.file_id, () =>
    blob_status(ctx, entry, options.fast === true),
  );
  if (status !== 'intact') tally.failures.push({ id: entry.file_id, reason: status });
}

/**
 * Whether the entry claims a stored blob at all.
 *
 * A tombstone has nothing to verify, and neither has a folder entry, which stores no content. An entry that names a blob but records no checksum is a
 * different thing: it is unverifiable, which used to exclude it from `total_checked` entirely, so
 * a snapshot full of them verified as clean without a single byte being read (issue #341).
 */
function entry_claims_blob(entry: DriveManifestEntry): boolean {
  return (
    entry.change_type !== 'deleted' &&
    is_file_entry(entry) &&
    entry.storage_key !== undefined &&
    entry.storage_key.length > 0
  );
}

/**
 * What the entry's blob turned out to be. Fast mode only asks storage whether it exists; full mode
 * reads, decrypts and hashes it. A missing checksum counts as damage in both modes because it is a
 * manifest defect that needs no read to detect (issue #341). A failed read throws, and the checker
 * decides what it says about the blob.
 */
async function blob_status(
  ctx: TenantContext,
  { storage_key, checksum }: DriveManifestEntry,
  fast: boolean,
): Promise<StoredObjectStatus> {
  if (!storage_key || !checksum) return 'damaged';
  if (fast) return (await ctx.storage.exists(storage_key)) ? 'intact' : 'absent';
  const actual = await restart_broken_stream(() => stream_sha256_from_storage(ctx, storage_key));
  return is_checksum_mismatch(actual, checksum) ? 'damaged' : 'intact';
}

function is_checksum_mismatch(actual_checksum: string, expected_checksum: string): boolean {
  if (actual_checksum.length !== expected_checksum.length) return true;
  const a = Buffer.from(actual_checksum, 'utf8');
  const b = Buffer.from(expected_checksum, 'utf8');
  return !timingSafeEqual(a, b);
}
