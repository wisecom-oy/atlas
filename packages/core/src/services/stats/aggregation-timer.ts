import { performance } from 'node:perf_hooks';

/** Runs a pure aggregation and returns its result with the time it took, as `aggregation_us`. */
export function with_aggregation_time<T>(aggregate: () => T): T & { aggregation_us: number } {
  const start = performance.now();
  const result = aggregate();
  const elapsed_us = Math.round((performance.now() - start) * 1000);
  return { ...result, aggregation_us: elapsed_us };
}
