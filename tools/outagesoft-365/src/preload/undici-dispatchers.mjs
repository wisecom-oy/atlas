/**
 * Where Node's built-in `fetch` keeps its undici global dispatcher.
 *
 * The slot is `Symbol.for('undici.globalDispatcher.<n>')` and the number moves
 * with undici's major version: Node 22 and 24 read `.1`, Node 26 (undici 8)
 * reads `.2` and keeps `.1` only as a `Dispatcher1Wrapper` for older userland
 * undici copies. Neither slot exists until fetch is first used, and reading
 * `globalThis.fetch` is not enough to create it.
 */

const SLOT_DESCRIPTION = /^undici\.globalDispatcher\.\d+$/;

/** Makes fetch create its global dispatcher slots with one throwaway `data:` fetch. */
export function create_fetch_dispatcher_slots() {
  try {
    fetch('data:,warm').catch(() => {});
  } catch {
    /* a fetch that throws synchronously still may have created the slots */
  }
}

/** Every `undici.globalDispatcher.<n>` slot present on globalThis, whatever its number. */
export function undici_dispatcher_slots() {
  return Object.getOwnPropertySymbols(globalThis).filter((symbol) =>
    SLOT_DESCRIPTION.test(symbol.description ?? ''),
  );
}

/** True when the dispatcher in `slot` has the `compose` method the re-route needs. */
export function slot_composable(slot) {
  return typeof globalThis[slot]?.compose === 'function';
}
