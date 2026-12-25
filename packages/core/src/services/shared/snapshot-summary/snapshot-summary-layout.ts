import type { HeldOwnerLease, SnapshotSummary, TenantContext } from '@wisecom/atlas-types';

/**
 * How one workload keeps its per-owner snapshot summary index (#625): where the summary and the
 * manifests live, how a manifest is read and summarised, and how a stored row's workload fields
 * are read back. Outlook, OneDrive and SharePoint differ only in these.
 */
export interface SnapshotSummaryLayout<TManifest, TSummary extends SnapshotSummary> {
  /** Workload name for operator-facing messages, e.g. `OneDrive`. */
  readonly label: string;
  readonly summary_key: (owner_id: string) => string;
  /** Prefix listing every manifest of one owner. */
  readonly manifest_prefix: (owner_id: string) => string;
  /** Prefix listing every manifest of the workload, `{root}{owner_id}/{snapshot_id}.json`. */
  readonly manifest_root_prefix: string;
  readonly manifest_key: (owner_id: string, snapshot_id: string) => string;
  /**
   * Reads one manifest the way the workload's listings do. Undefined when absent; raises
   * `UnreadableContentError` when it fails to decrypt, parse, or identify as its key.
   */
  readonly read_manifest: (ctx: TenantContext, key: string) => Promise<TManifest | undefined>;
  /** Builds the row recorded for a manifest stored at `manifest_key`. */
  readonly summarize: (manifest: TManifest, manifest_key: string) => TSummary;
  /**
   * Reads a stored row's workload fields on top of its validated common fields; undefined when
   * they are malformed, which makes the reader decrypt that manifest instead.
   */
  readonly parse_details: (
    row: Readonly<Record<string, unknown>>,
    common: SnapshotSummary,
  ) => TSummary | undefined;
  /**
   * Whether a parsed row carries every field the workload's readers now need. A row that does not
   * (written before the field existed) is reconciled as rowless: its manifest is decrypted, and the
   * next write replaces the row (#726). Absent means every parsed row is current.
   */
  readonly is_current?: (summary: TSummary) => boolean;
  /**
   * Fills the row fields that depend on the owner's other snapshots. `persist` is true right
   * before a summary write: the hook may then store what it moves out of the rows. Absent where
   * every row stands alone.
   */
  readonly complete_rows?: (
    ctx: TenantContext,
    owner_id: string,
    rows: readonly TSummary[],
    persist: boolean,
  ) => Promise<TSummary[]>;
  /** Removes what `complete_rows` stored for snapshots whose rows a delete or prune dropped. */
  readonly forget_rows?: (
    ctx: TenantContext,
    owner_id: string,
    snapshot_ids: readonly string[],
  ) => Promise<void>;
}

/**
 * Completes rows for a summary write. A layout that stores objects beside the summary does so only
 * while `lease` is still held, so an owner lost to an erasure gets none (#623).
 */
export async function complete_summary_rows_for_write<TManifest, TSummary extends SnapshotSummary>(
  ctx: TenantContext,
  layout: SnapshotSummaryLayout<TManifest, TSummary>,
  owner_id: string,
  rows: readonly TSummary[],
  lease: HeldOwnerLease | undefined,
): Promise<TSummary[]> {
  if (layout.complete_rows === undefined) return [...rows];
  lease?.assert_held();
  return layout.complete_rows(ctx, owner_id, rows, true);
}

/** Completes rows for a read, which never writes; rows without a `complete_rows` hook stand alone. */
export async function complete_summary_rows_for_read<TManifest, TSummary extends SnapshotSummary>(
  ctx: TenantContext,
  layout: SnapshotSummaryLayout<TManifest, TSummary>,
  owner_id: string,
  rows: readonly TSummary[],
): Promise<TSummary[]> {
  return layout.complete_rows ? layout.complete_rows(ctx, owner_id, rows, false) : [...rows];
}

/** Reads an optional string field of a stored row; `null` when present with another type. */
export function optional_string(
  row: Readonly<Record<string, unknown>>,
  field: string,
): string | undefined | null {
  const value = row[field];
  if (value === undefined) return undefined;
  return typeof value === 'string' ? value : null;
}

/** Reads a non-negative count field of a stored row; undefined when it is not one. */
export function stored_count(
  row: Readonly<Record<string, unknown>>,
  field: string,
): number | undefined {
  const value = row[field];
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
}

/** The row field that repeats a manifest's `builds_on`; empty when it is absent or malformed. */
export function summary_link(builds_on: unknown): Pick<SnapshotSummary, 'builds_on'> {
  return typeof builds_on === 'string' || builds_on === null ? { builds_on } : {};
}

/** Orders summaries newest first by `created_at`. */
export function newest_summaries_first<T extends SnapshotSummary>(summaries: T[]): T[] {
  return summaries.sort((a, b) => b.created_at.getTime() - a.created_at.getTime());
}
