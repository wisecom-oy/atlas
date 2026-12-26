import type { OperationControlOptions } from '@wisecom/atlas-types';

/** Whether the caller has asked the prune, or a read of its references, to stop. */
export function is_prune_interrupted(
  options: Pick<OperationControlOptions, 'should_interrupt' | 'abort_signal'>,
): boolean {
  return options.abort_signal?.aborted === true || options.should_interrupt?.() === true;
}
