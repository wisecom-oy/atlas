import type {
  HeldOwnerLease,
  RetentionExtensionReport,
  StorageObjectRetention,
  TenantContext,
} from '@wisecom/atlas-types';
import type { RetentionExtension } from '@/services/shared/object-lock/run-object-lock';
import {
  ObjectRetentionExtender,
  type RetentionStorage,
  type RetentionTally,
} from '@/services/shared/retention-extension/object-retention-extender';
import {
  load_retention_coverage,
  save_retention_coverage,
  type RetentionCoverage,
  type RetentionOwner,
} from '@/services/shared/retention-extension/retention-coverage-record';
import { logger } from '@/utils/logger';

/** Storage keys, possibly repeated or absent, as a manifest's entries name them. */
export type ReferencedKeys = Iterable<string | undefined>;

/** What the owner's newest snapshot references once the run has committed. */
export interface ReferencedSnapshot {
  readonly snapshot_id: string;
  /**
   * The newest snapshot before the run. The same as `snapshot_id` when the run wrote none, and
   * undefined for the owner's first.
   */
  readonly previous_snapshot_id: string | undefined;
  /**
   * The documents a restore or verification of the snapshot reads: manifests, their parts, shards
   * and version indexes. Looked at in every run, because a prune replaces a manifest with one that
   * is locked only until its own snapshot's date.
   */
  readonly documents: () => Promise<ReferencedKeys>;
  /** Every content object the snapshot references. */
  readonly content: () => Promise<ReferencedKeys>;
  /** The content it references and the previous snapshot may not. */
  readonly added_content: () => Promise<ReferencedKeys>;
}

/** The run that extends retention, after it has saved its snapshot and cursor. */
export interface RetentionExtensionRun {
  readonly ctx: TenantContext;
  readonly lease: Pick<HeldOwnerLease, 'assert_held'>;
  readonly owner: RetentionOwner;
  readonly extension: RetentionExtension;
  /** Looks at every object, also when the coverage record says it is not needed. */
  readonly force_full: boolean;
  readonly should_interrupt: () => boolean;
}

/** What the run's result reports about the extension. */
export interface RetentionExtensionOutcome {
  readonly report: RetentionExtensionReport;
  /** Why some object may not be locked long enough; absent when all are. */
  readonly problem?: string | undefined;
}

const NOTHING_REFERENCED: RetentionExtensionReport = Object.freeze({
  extended: 0,
  already_sufficient: 0,
  failed: 0,
  checked_all_content: true,
});

const INTERRUPTED = 'the run was interrupted';

/**
 * Locks everything the owner's newest snapshot references at least until the run's retain-until
 * instant (issue #1214).
 *
 * A pass over every object is needed once per retention step. It leaves a coverage record, and
 * while that covers the previous snapshot and the instant, the run looks only at the snapshot's
 * documents and at content that is new to it. Objects the run wrote itself carry its date already
 * and are not looked at.
 *
 * Never rejects: the snapshot is saved by now, so whatever stops the extension becomes a problem in
 * the outcome. The record is written only when every object is known to be locked long enough.
 *
 * @param snapshot Undefined for an owner without a snapshot, which leaves nothing to lock.
 */
export async function extend_snapshot_retention(
  run: RetentionExtensionRun,
  snapshot: ReferencedSnapshot | undefined,
): Promise<RetentionExtensionOutcome> {
  if (snapshot === undefined) return { report: NOTHING_REFERENCED };
  const { mode, retain_until } = run.extension.policy;
  const target = { mode, retain_until: new Date(retain_until) };
  const extender = new ObjectRetentionExtender(retention_storage(run.ctx), target, () => {
    run.lease.assert_held();
    return !run.should_interrupt();
  });
  let checked_all_content = false;
  let error: unknown;
  try {
    if (run.should_interrupt()) throw new Error(INTERRUPTED);
    const coverage = await load_retention_coverage(run.ctx, run.owner);
    checked_all_content = run.force_full || !covers(coverage, snapshot, target.retain_until);
    const content = checked_all_content ? snapshot.content : snapshot.added_content;
    const keys = reused_keys(run.extension, await snapshot.documents(), await content());
    announce_long_pass(keys.size, target.retain_until);
    await extender.extend(keys);
    if (extender.tally.failed === 0) await save_coverage(run, snapshot, target, coverage);
  } catch (err) {
    error = err;
  }
  const { extended, already_sufficient, failed } = extender.tally;
  const problem = describe_problem(run, extender.tally, error);
  return {
    report: { extended, already_sufficient, failed, checked_all_content },
    ...(problem !== undefined && { problem }),
  };
}

/**
 * Adds the outcome to a backup result. A problem is an error of the run and makes it unhealthy.
 */
export function with_retention_extension<
  T extends { readonly summary: { readonly errors: string[]; readonly healthy: boolean } },
>(result: T, outcome: RetentionExtensionOutcome | undefined): T {
  if (outcome === undefined) return result;
  const { report, problem } = outcome;
  if (problem === undefined) return { ...result, retention_extension: report };
  const { summary } = result;
  return {
    ...result,
    retention_extension: report,
    summary: { ...summary, errors: [...summary.errors, problem], healthy: false },
  };
}

/** Whether an earlier run already locked what the previous snapshot references for long enough. */
function covers(
  coverage: RetentionCoverage | undefined,
  { previous_snapshot_id }: ReferencedSnapshot,
  retain_until: Date,
): boolean {
  return (
    coverage !== undefined &&
    coverage.snapshot_id === previous_snapshot_id &&
    Date.parse(coverage.covered_until) >= retain_until.getTime()
  );
}

async function save_coverage(
  run: RetentionExtensionRun,
  { snapshot_id }: ReferencedSnapshot,
  { retain_until }: StorageObjectRetention,
  stored: RetentionCoverage | undefined,
): Promise<void> {
  const covered_until = retain_until.toISOString();
  if (stored?.snapshot_id === snapshot_id && stored.covered_until === covered_until) return;
  run.lease.assert_held();
  await save_retention_coverage(run.ctx, run.owner, { snapshot_id, covered_until });
}

/** The distinct keys the run did not write itself. */
function reused_keys({ locked_keys }: RetentionExtension, ...lists: ReferencedKeys[]): Set<string> {
  const keys = new Set<string>();
  for (const list of lists) {
    for (const key of list) if (key && !locked_keys.has(key)) keys.add(key);
  }
  return keys;
}

/** Objects from which a pass can take long enough to look like a hang on a slow endpoint. */
const LONG_PASS_OBJECTS = 1000;

function announce_long_pass(count: number, retain_until: Date): void {
  if (count < LONG_PASS_OBJECTS) return;
  logger.info(
    `Checking the retention of ${count} stored objects, to lock them until ${retain_until.toISOString()}`,
  );
}

function describe_problem(
  run: RetentionExtensionRun,
  tally: RetentionTally,
  error: unknown,
): string | undefined {
  const until = `until ${run.extension.policy.retain_until}`;
  if (error !== undefined) {
    const reason = error instanceof Error ? error.message : String(error);
    return `The snapshot's objects may not all be locked ${until}: ${reason}`;
  }
  if (tally.failed === 0) return undefined;
  const reason =
    tally.first_failure ?? (run.should_interrupt() ? INTERRUPTED : 'they were not reached');
  return `${tally.failed} object(s) of the snapshot may not be locked ${until}: ${reason}`;
}

/** `apply_run_retention` refuses a run whose storage lacks either call. */
function retention_storage({ storage }: TenantContext): RetentionStorage {
  return {
    read_retention: (key) => storage.read_retention!(key),
    set_retention: (key, retention) => storage.set_retention!(key, retention),
  };
}
