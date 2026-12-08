/**
 * The longest Retry-After Atlas waits out, in seconds.
 *
 * Mirrors `MAX_RETRY_AFTER_MS` in packages/m365-graph/src/retry/graph-retry-after.ts. Atlas waits out a
 * Retry-After up to this value and fails the call at once above it. The tool is plain `.mjs` with
 * no build, so it cannot import the TypeScript constant; the selfcheck reads that source file and
 * fails when the two disagree, so a change to Atlas's cap cannot leave the throttle faults
 * describing the wrong side of it.
 */
export const ATLAS_MAX_RETRY_AFTER_S = 3600;
