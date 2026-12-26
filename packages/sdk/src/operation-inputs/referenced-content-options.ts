import type { ReferencedContentQuery, ReferencedContentSdkOptions } from '@wisecom/atlas-types';

/**
 * Checks and converts `findReferencedContent` options at the call boundary. The candidates are
 * copied, so a caller that changes its array during the read cannot change what is answered.
 */
export function adapt_referenced_content_options(
  options: ReferencedContentSdkOptions | undefined,
  method: string,
): ReferencedContentQuery {
  const candidates: unknown = options?.candidates;
  if (!Array.isArray(candidates) || !candidates.every((key) => typeof key === 'string')) {
    throw new TypeError(`${method} requires candidates to be an array of storage keys`);
  }
  const signal = options?.signal;
  return {
    candidates: [...candidates],
    ...(signal && { should_interrupt: () => signal.aborted, abort_signal: signal }),
  };
}
