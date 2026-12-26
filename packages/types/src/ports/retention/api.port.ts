import type { Camelize } from '@/public/case-convert';
import type { ReferencedContentResult } from '@/ports/retention/referenced-content.port';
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

/** Options of `findReferencedContent` on every workload API. */
export interface ReferencedContentSdkOptions {
  /** Storage keys of the owner's content objects, exactly as a bucket listing returns them. */
  readonly candidates: readonly string[];
  /** Stops the read before its next storage request; the result is then `unknown`. */
  readonly signal?: AbortSignal;
}

/** Which candidates are referenced, or why that is unknown. */
export type ReferencedContentSdkResult = Camelize<ReferencedContentResult>;
