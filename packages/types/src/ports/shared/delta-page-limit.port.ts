/**
 * Bounds a delta read to its first `max_pages` pages. A status peek passes it so a poll never
 * downloads a whole backlog; a backup never does, because it must read every page to its delta
 * link.
 */
export interface DeltaPageLimit {
  readonly max_pages: number;
}
