import { randomBytes } from 'node:crypto';
import type { ChannelRun } from '@/services/backup/channel-run-state';

/**
 * A resumed read continues where an earlier run stopped, so what that run read can have changed
 * since. Before it finishes, it follows the delta link it already holds once more, and the channel
 * then holds what existed when this run started (issue #1171).
 *
 * The catch-up is a delta phase entered with a link in hand. Its checkpoint uses the fields a delta
 * phase always had, so an older Atlas can resume it.
 */

/** Whether the delta phase follows a link the read already holds, instead of a first pass. */
export function is_catching_up(run: ChannelRun): boolean {
  return run.phase === 'delta' && run.pending_delta_link !== undefined;
}

/**
 * Ends the delta or list phase. The read moves on to `next`, or first to the catch-up when it still
 * owes one. The catch-up comes before the retry step, which then skips the roots it applied.
 */
export function finish_main_read(run: ChannelRun, next: 'retry' | 'done'): void {
  run.next_page = undefined;
  run.phase = next;
  if (!run.catch_up_owed || run.pending_delta_link === undefined) return;
  run.catch_up_owed = false;
  run.phase = 'delta';
  run.next_page = run.pending_delta_link;
}

/**
 * Places a run just loaded from its checkpoint.
 *
 * - A read past its pages goes straight to the catch-up. One stopped in the catch-up starts it again
 *   from its link, so this run asks for all of it.
 * - A read stopped between two pages continues there and catches up afterwards.
 * - A read without a delta link cannot ask what changed, so it lists the channel again from the
 *   start, with the threads it already stored as the previous state.
 */
export function place_resumed_read(run: ChannelRun): void {
  if (run.phase === 'delta' && !is_catching_up(run)) {
    if (run.next_page === undefined) restart_resumed_read(run);
  } else if (run.pending_delta_link === undefined) {
    restart_resumed_read(run);
    run.phase = 'list';
  } else if (run.phase !== 'list') {
    finish_main_read(run, 'retry');
  }
}

/**
 * Restarts a resumed read, so this run reads everything itself and owes no catch-up. No root counts
 * as read any more, or the listing would skip one an earlier run applied. The threads the segments
 * hold stay, and the next flush writes them as one segment that replaces the old ones.
 */
export function restart_resumed_read(run: ChannelRun): void {
  run.next_page = undefined;
  run.pending_delta_link = undefined;
  run.catch_up_owed = false;
  run.seen.clear();
  run.stamp = randomBytes(4).toString('hex');
  run.segments = [];
  run.carried = Object.keys(run.state.threads).filter(
    (id) => run.state.threads[id] !== run.baseline_threads[id],
  );
}
