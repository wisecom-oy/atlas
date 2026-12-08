import type { Camelize } from '@/public/case-convert';
import type { SnapshotPruneResult } from '@/ports/retention/use-case.port';

/** Options of `pruneSnapshots` on every workload API. */
export interface SnapshotPruneSdkOptions {
  /**
   * The cut-off: a `Date`, an ISO 8601 date or date-time, or an age such as `90d`, `12w` or `36h`
   * counted back from now. Snapshots created strictly before it are removed; one created at
   * exactly this instant is kept. The newest snapshot is always kept.
   */
  readonly before: Date | string;
  /** Report what would be removed and change nothing. */
  readonly dryRun?: boolean;
  /** Stops the run between steps; a repeated run continues where it stopped. */
  readonly signal?: AbortSignal;
}

/** What `pruneSnapshots` removed, or for a dry run would remove. */
export type SnapshotPruneSdkResult = Camelize<SnapshotPruneResult>;
