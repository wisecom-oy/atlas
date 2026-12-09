import { GraphUnavailableError, StorageFullError, ThrottledError } from '@wisecom/atlas-types';
import { camelize } from '@wisecom/atlas-types/public/case-convert';

/**
 * Runs a multi-owner backup whose rejection carries the results of the owners it finished before
 * it stopped, and camelises them the way a resolved backup is camelised (issue #1012). The field
 * stays non-enumerable, so logging the error does not print every result.
 */
export async function with_camelized_completed_results<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    if (carries_completed_results(err)) {
      Object.defineProperty(err, 'completed_results', {
        value: camelize(err.completed_results),
        enumerable: false,
        configurable: true,
      });
    }
    throw err;
  }
}

function carries_completed_results(err: unknown): err is (
  StorageFullError | GraphUnavailableError | ThrottledError
) & {
  completed_results: readonly unknown[];
} {
  return (
    (err instanceof StorageFullError ||
      err instanceof GraphUnavailableError ||
      err instanceof ThrottledError) &&
    err.completed_results !== undefined
  );
}
