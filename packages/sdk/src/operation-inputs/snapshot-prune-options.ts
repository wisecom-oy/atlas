import type { SnapshotPruneOptions, SnapshotPruneSdkOptions } from '@wisecom/atlas-types';
import { parse_prune_cutoff } from '@wisecom/atlas-types/domain/shared/prune-cutoff';

/**
 * Checks and converts `pruneSnapshots` options at the call boundary. A prune deletes data, so a
 * cut-off that does not parse fails here with the method named, rather than being read as some
 * other instant; JavaScript callers reach this without the compiler's help.
 */
export function adapt_prune_options(
  options: SnapshotPruneSdkOptions | undefined,
  method: string,
): SnapshotPruneOptions {
  if (typeof options !== 'object' || options === null) {
    throw new TypeError(`${method} requires an options object with a before date`);
  }
  if (options.dryRun !== undefined && typeof options.dryRun !== 'boolean') {
    throw new TypeError(`${method} requires dryRun to be a boolean when given`);
  }
  const { signal } = options;
  return {
    before: parse_cutoff(options.before, method),
    dry_run: options.dryRun === true,
    ...(signal && { should_interrupt: () => signal.aborted, abort_signal: signal }),
  };
}

/**
 * Reads `before` the way the CLI reads `--before`: a `Date`, an ISO 8601 date or date-time, or an
 * age such as `90d` counted back from now. A string `Date` would read some other way, such as
 * `Dec 1 2026`, is refused.
 */
function parse_cutoff(before: unknown, method: string): Date {
  const cutoff =
    before instanceof Date
      ? new Date(before.getTime())
      : typeof before === 'string'
        ? parse_prune_cutoff(before, new Date())
        : undefined;
  if (cutoff === undefined || Number.isNaN(cutoff.getTime())) {
    throw new TypeError(
      `${method} requires before to be a valid Date, an ISO 8601 date such as 2026-08-01, ` +
        'or an age such as 90d',
    );
  }
  return cutoff;
}
