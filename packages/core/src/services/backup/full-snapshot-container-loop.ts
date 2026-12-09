import type { BackupProgressReporter, OperationControlOptions } from '@wisecom/atlas-types';
import { is_full_snapshot_run_fatal } from '@/services/shared/full-snapshot/full-snapshot-run-fatal';
import type { FullSnapshotWorkload } from '@/services/shared/full-snapshot/full-snapshot-manifest-store';
import { emit_operation_progress } from '@/services/shared/run-lifecycle/operation-progress';
import { append_all } from '@/utils/append-all';

/** How one container's delta sync ended: its final entries and link, or cut short. */
export type ContainerSyncResult<E> =
  | {
      readonly complete: true;
      readonly entries: readonly E[];
      readonly delta_link: string | undefined;
      readonly objects_stored: number;
      readonly errors: readonly string[];
      /** Attachments the entries carry that the backup does not capture. Omitted, none. */
      readonly attachments_skipped?: number | undefined;
      /** Data the sync knowingly left out, one line each. Omitted, none. */
      readonly warnings?: readonly string[] | undefined;
    }
  | { readonly complete: false; readonly objects_stored: number };

/** The names a backup uses in progress events and its error lines. */
export interface ContainerLoopNames {
  readonly workload: FullSnapshotWorkload;
  /** How a failed container's error line names it: `Calendar`, `Contacts folder`. */
  readonly container_label: string;
  /** How a progress row counts failed items: `event`, `contact`. */
  readonly item_noun: string;
  /**
   * Whether a container whose sync threw while the run was being cancelled still reports its
   * `processing` progress event. Calendar does and Contacts does not; omitted, it does not.
   */
  readonly progress_after_cancelled_sync?: boolean | undefined;
}

/** The per-container steps of one run. */
export interface ContainerLoopSteps<G, E> {
  readonly should_interrupt: () => boolean;
  /** Delta-syncs one container on top of `base`, its entries from the previous snapshot. */
  readonly sync: (
    container: G,
    base: readonly E[],
    read_link: string | undefined,
  ) => Promise<ContainerSyncResult<E>>;
  readonly id_of: (entry: E) => string;
  readonly container_of: (entry: E) => string;
}

/** Inputs describing the previous, consistent state of the mailbox. */
export interface ContainerLoopState<E> {
  readonly previous_entries: readonly E[];
  readonly read_links: Readonly<Record<string, string>>;
  readonly kept_links: Readonly<Record<string, string>>;
}

/** Final entries and delta links for every listed container, plus run-level counts. */
export interface ContainerLoopOutcome<E> {
  readonly entries: readonly E[];
  readonly delta_link_by_container: Record<string, string>;
  readonly objects_stored: number;
  readonly attachments_skipped: number;
  readonly errors: string[];
  readonly warnings: string[];
  readonly interrupted: boolean;
}

/**
 * One container's state after the loop. `fresh` is false when the container was not synced this
 * run and carries the previous snapshot's entries instead.
 */
interface ContainerState<E> {
  readonly entries: readonly E[];
  readonly delta_link?: string | undefined;
  readonly fresh: boolean;
}

/** Run-level counters every container adds to. */
interface RunTotals {
  readonly errors: string[];
  readonly warnings: string[];
  objects_stored: number;
  attachments_skipped: number;
}

/** Where a container's outcome is recorded: the run totals and its progress row. */
interface LoopRecorder {
  readonly names: ContainerLoopNames;
  readonly reporter: BackupProgressReporter;
  readonly totals: RunTotals;
}

/** The run-scoped values every container's sync shares. */
interface LoopRun<G, E> extends LoopRecorder {
  readonly steps: ContainerLoopSteps<G, E>;
}

/** How one container's turn ended, and whether it reports a progress event. */
interface ContainerTurn<E> {
  readonly state: ContainerState<E>;
  readonly interrupted: boolean;
  readonly report_progress: boolean;
}

function previous_state_for<G extends { readonly id: string }, E>(
  steps: ContainerLoopSteps<G, E>,
  container: G,
  state: ContainerLoopState<E>,
): ContainerState<E> {
  const entries = state.previous_entries.filter(
    (entry) => steps.container_of(entry) === container.id,
  );
  return { entries, delta_link: state.kept_links[container.id], fresh: false };
}

/** Marks a synced container's row done, or failed when items failed or attachments were left out. */
function report_container_outcome<E>(
  run: LoopRecorder,
  index: number,
  result: Extract<ContainerSyncResult<E>, { complete: true }>,
): void {
  const attachments_skipped = result.attachments_skipped ?? 0;
  if (result.errors.length > 0) {
    run.reporter.mark_error(index, `${result.errors.length} ${run.names.item_noun}(s) failed`);
  } else if (attachments_skipped > 0) {
    run.reporter.mark_error(index, `${attachments_skipped} attachment(s) not captured`);
  } else {
    run.reporter.mark_done(index, result.objects_stored, 0, 0);
  }
}

/** Adds a complete sync's counts to the run totals and reports its row. */
function record_complete_sync<E>(
  run: LoopRecorder,
  index: number,
  result: Extract<ContainerSyncResult<E>, { complete: true }>,
): void {
  run.totals.attachments_skipped += result.attachments_skipped ?? 0;
  append_all(run.totals.errors, result.errors);
  append_all(run.totals.warnings, result.warnings ?? []);
  report_container_outcome(run, index, result);
}

/**
 * Syncs one container and records its outcome. A container that fails or is interrupted keeps its
 * previous state. Auth, licence and storage-full failures end the run.
 */
async function sync_one_container<
  G extends { readonly id: string; readonly display_name: string },
  E,
>(
  run: LoopRun<G, E>,
  container: G,
  index: number,
  previous: ContainerState<E>,
  read_link: string | undefined,
): Promise<ContainerTurn<E>> {
  const { names, steps, reporter, totals } = run;
  reporter.mark_active(index);
  try {
    const result = await steps.sync(container, previous.entries, read_link);
    totals.objects_stored += result.objects_stored;
    if (!result.complete) return { state: previous, interrupted: true, report_progress: true };
    record_complete_sync(run, index, result);
    return {
      state: { entries: result.entries, delta_link: result.delta_link, fresh: true },
      interrupted: false,
      report_progress: true,
    };
  } catch (err) {
    if (is_full_snapshot_run_fatal(err)) throw err;
    // A Graph call cut short by cancellation is the run stopping, not the container failing.
    if (steps.should_interrupt()) {
      return {
        state: previous,
        interrupted: true,
        report_progress: names.progress_after_cancelled_sync === true,
      };
    }
    const message = err instanceof Error ? err.message : String(err);
    totals.errors.push(`${names.container_label} ${container.display_name} failed: ${message}`);
    reporter.mark_error(index, message);
    return { state: previous, interrupted: false, report_progress: true };
  }
}

/**
 * Syncs every listed container in order. Containers that are interrupted or fail keep their
 * previous entries and delta link, so the next run retries them from a consistent point. Auth,
 * licence and storage-full failures end the run, since no other container can succeed either.
 */
export async function sync_full_snapshot_containers<
  G extends { readonly id: string; readonly display_name: string },
  E,
>(
  names: ContainerLoopNames,
  steps: ContainerLoopSteps<G, E>,
  containers: readonly G[],
  state: ContainerLoopState<E>,
  control: OperationControlOptions,
  reporter: BackupProgressReporter,
): Promise<ContainerLoopOutcome<E>> {
  const states: ContainerState<E>[] = [];
  const totals: RunTotals = { errors: [], warnings: [], objects_stored: 0, attachments_skipped: 0 };
  const run: LoopRun<G, E> = { names, steps, reporter, totals };
  let interrupted = false;
  for (const [index, container] of containers.entries()) {
    const previous = previous_state_for(steps, container, state);
    if (interrupted || steps.should_interrupt()) {
      interrupted = true;
      states.push(previous);
      continue;
    }
    const link = state.read_links[container.id];
    const turn = await sync_one_container(run, container, index, previous, link);
    states.push(turn.state);
    interrupted = turn.interrupted;
    if (!turn.report_progress) continue;
    emit_operation_progress(control, {
      operation: 'backup',
      workload: names.workload,
      phase: 'processing',
      processed: index + 1,
      total: containers.length,
    });
  }
  if (interrupted) reporter.mark_all_pending_interrupted();
  return {
    entries: merge_container_entries(steps.id_of, states),
    delta_link_by_container: collect_links(containers, states),
    ...totals,
    interrupted,
  };
}

/**
 * Flattens container states. An item moved out of a container that failed this run into one that
 * synced would otherwise appear twice; the synced container's view wins because it is current.
 */
function merge_container_entries<E>(
  id_of: (entry: E) => string,
  states: readonly ContainerState<E>[],
): E[] {
  const fresh_ids = new Set(states.filter((s) => s.fresh).flatMap((s) => s.entries.map(id_of)));
  return states.flatMap((s) =>
    s.fresh ? [...s.entries] : s.entries.filter((entry) => !fresh_ids.has(id_of(entry))),
  );
}

function collect_links(
  containers: readonly { readonly id: string }[],
  states: readonly ContainerState<unknown>[],
): Record<string, string> {
  const links: Record<string, string> = {};
  for (const [index, container] of containers.entries()) {
    const link = states[index]?.delta_link;
    if (link !== undefined) links[container.id] = link;
  }
  return links;
}
