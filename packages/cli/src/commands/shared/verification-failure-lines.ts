import { logger } from '@wisecom/atlas-core';
import type { VerificationFailure, VerificationFailureReason } from '@wisecom/atlas-types';

const REASON_LABELS: Record<VerificationFailureReason, string> = {
  absent: 'missing',
  damaged: 'blob mismatch',
  unreadable: 'could not be read',
};

/** One line per failed object, led by the reason, such as `could not be read: <id>`. */
export function verification_failure_lines(
  failed_ids: readonly string[],
  failures: readonly VerificationFailure[] | undefined,
): string[] {
  if (failures === undefined) return failed_ids.map((id) => `${REASON_LABELS.damaged}: ${id}`);
  return failures.map(({ id, reason }) => `${REASON_LABELS[reason]}: ${id}`);
}

/** How many of the failures are objects storage did not return. */
export function count_unreadable(failures: readonly VerificationFailure[] | undefined): number {
  return failures?.filter((failure) => failure.reason === 'unreadable').length ?? 0;
}

/** Says what an object that could not be read means, when there is one. */
export function note_unreadable_objects(count: number): void {
  if (count === 0) return;
  logger.warn(
    `${count} object(s) could not be read, although storage answered other reads. Their stored ` +
      'copies may be intact: check the storage errors above, then verify again.',
  );
}
