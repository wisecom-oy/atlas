/**
 * Runs one upload at a time per storage key.
 *
 * A page's messages are stored concurrently, and two with identical content resolve to the same
 * content-addressed key. Both would see the key absent and both would upload it: the second write
 * is a redundant object version, which a versioned or Object Lock bucket keeps, and the run would
 * count one message as stored twice. Queued behind the first, the second finds the key present and
 * deduplicates, as it did when messages were stored one after another.
 *
 * Only ordering depends on this. Each task still checks the key itself, so a task that runs after
 * a failed one simply uploads.
 */

const uploads_in_flight = new WeakMap<object, Map<string, Promise<void>>>();

/**
 * Runs `task` after every earlier task for the same `key` of the same `storage` has settled.
 * Resolves or rejects with the task's own outcome; an earlier task's failure does not reach it.
 */
export async function run_one_upload_per_key<T>(
  storage: object,
  key: string,
  task: () => Promise<T>,
): Promise<T> {
  const by_key = uploads_for(storage);
  const earlier = by_key.get(key) ?? Promise.resolve();
  const run = earlier.then(task);
  const settled = run.then(
    () => undefined,
    () => undefined,
  );
  by_key.set(key, settled);
  try {
    return await run;
  } finally {
    // A later task for the key replaced the entry and owns its removal.
    if (by_key.get(key) === settled) by_key.delete(key);
  }
}

/** The uploads in flight on one storage, created on first use. */
function uploads_for(storage: object): Map<string, Promise<void>> {
  let by_key = uploads_in_flight.get(storage);
  if (!by_key) {
    by_key = new Map();
    uploads_in_flight.set(storage, by_key);
  }
  return by_key;
}
