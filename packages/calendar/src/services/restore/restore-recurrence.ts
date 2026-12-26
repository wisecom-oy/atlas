import type { GraphEventPayload } from '@wisecom/atlas-types';
import type { RestoreWriteDeps } from '@/services/restore/restore-event-writer';
import { build_exception_patch } from '@/services/restore/restore-event-payload';
import { error_message } from '@/services/shared/error-message';
import { is_record } from '@/services/shared/json-record';
import { refused_item } from '@wisecom/atlas-core/services/shared/restore-target/restore-write-refusals';
import { is_full_snapshot_run_fatal } from '@wisecom/atlas-core/services/shared/full-snapshot/full-snapshot-run-fatal';
import { full_snapshot_target_ref } from '@wisecom/atlas-core/services/shared/full-snapshot/full-snapshot-mailbox-ref';

const DAY_MS = 24 * 60 * 60 * 1000;

/** `OID.<master id>.<yyyy-mm-dd>`: the date of a cancelled occurrence in the series' zone. */
const CANCELLED_OCCURRENCE = /\.(\d{4}-\d{2}-\d{2})$/;

/** Exchange's refusal to move an occurrence onto or past the day another one is on. */
const CROSSES_ANOTHER_OCCURRENCE = 'ErrorOccurrenceCrossingBoundary';

/**
 * Passes over the refused moves of one series. Two settle any chain, one per direction; the rest
 * is margin, so a series Exchange keeps refusing costs a fixed number of attempts per move.
 */
const MAX_MOVE_PASSES = 5;

function zone_of(master: Readonly<Record<string, unknown>>): string {
  const start = master['start'];
  const zone = is_record(start) ? start['timeZone'] : undefined;
  return typeof zone === 'string' && zone !== '' ? zone : 'UTC';
}

function start_date_time(event: Readonly<Record<string, unknown>>): string {
  const start = event['start'];
  const value = is_record(start) ? start['dateTime'] : undefined;
  return typeof value === 'string' ? value : '';
}

/** Lists the restored series' instances in a window of a day either side of `instant_ms`. */
async function instances_around(
  deps: RestoreWriteDeps,
  series_id: string,
  instant_ms: number,
  time_zone: string,
): Promise<GraphEventPayload[]> {
  return deps.connector.list_series_instances(full_snapshot_target_ref(deps), series_id, {
    start: new Date(instant_ms - DAY_MS).toISOString(),
    end: new Date(instant_ms + 2 * DAY_MS).toISOString(),
    time_zone,
  });
}

/** Patches the restored occurrence that the stored exception replaced. */
async function apply_exception(
  deps: RestoreWriteDeps,
  series_id: string,
  exception: Readonly<Record<string, unknown>>,
  time_zone: string,
): Promise<void> {
  const original = typeof exception['originalStart'] === 'string' ? exception['originalStart'] : '';
  const original_ms = Date.parse(original);
  if (Number.isNaN(original_ms)) throw new Error('exception has no originalStart');
  const instances = await instances_around(deps, series_id, original_ms, time_zone);
  const match = instances.find(
    (instance) =>
      typeof instance['originalStart'] === 'string' &&
      Date.parse(instance['originalStart']) === original_ms,
  );
  if (match === undefined) throw new Error(`no occurrence at ${original} in the restored series`);
  await deps.connector.update_event(
    full_snapshot_target_ref(deps),
    match.id,
    build_exception_patch(exception),
  );
}

/** Removes the restored occurrence on the date the source series had cancelled. */
async function apply_cancellation(
  deps: RestoreWriteDeps,
  series_id: string,
  date: string,
  time_zone: string,
): Promise<void> {
  const instances = await instances_around(
    deps,
    series_id,
    Date.parse(`${date}T00:00:00Z`),
    time_zone,
  );
  const match = instances.find(
    (instance) => instance['type'] === 'occurrence' && start_date_time(instance).startsWith(date),
  );
  if (match === undefined) throw new Error(`no occurrence on ${date} in the restored series`);
  await deps.connector.delete_occurrence(full_snapshot_target_ref(deps), match.id);
}

/** Runs one replay step, turning a non-fatal failure into a message. */
async function attempt(
  failures: string[],
  label: string,
  step: () => Promise<void>,
): Promise<void> {
  try {
    await step();
  } catch (err) {
    const failure = refused_item(err);
    if (is_full_snapshot_run_fatal(failure)) throw failure;
    failures.push(`${label} not applied: ${error_message(failure)}`);
  }
}

/** An exception Exchange refused because another occurrence is still in its way. */
interface RefusedMove {
  readonly exception: Readonly<Record<string, unknown>>;
  readonly refusal: unknown;
}

function crosses_another_occurrence(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    err.code === CROSSES_ANOTHER_OCCURRENCE
  );
}

function latest_first(
  exceptions: readonly Readonly<Record<string, unknown>>[],
): Readonly<Record<string, unknown>>[] {
  const original_ms = (exception: Readonly<Record<string, unknown>>): number =>
    Date.parse(String(exception['originalStart'])) || 0;
  return [...exceptions].sort((a, b) => original_ms(b) - original_ms(a));
}

/** Applies each exception once, returning those another occurrence was in the way of. */
async function apply_exception_pass(
  deps: RestoreWriteDeps,
  series_id: string,
  exceptions: readonly Readonly<Record<string, unknown>>[],
  time_zone: string,
  failures: string[],
): Promise<RefusedMove[]> {
  const refused: RefusedMove[] = [];
  for (const exception of exceptions) {
    await attempt(failures, exception_label(exception), async () => {
      try {
        await apply_exception(deps, series_id, exception, time_zone);
      } catch (err) {
        if (!crosses_another_occurrence(err)) throw err;
        refused.push({ exception, refusal: err });
      }
    });
  }
  return refused;
}

/**
 * Applies a series' exceptions in an order Exchange accepts (issue #1170). Meetings that each moved
 * a day later only fit when the last one moves first, and meetings that moved earlier the other way
 * round, so refused moves are tried again in the opposite direction until a pass moves none.
 */
async function apply_exceptions(
  deps: RestoreWriteDeps,
  series_id: string,
  exceptions: readonly Readonly<Record<string, unknown>>[],
  time_zone: string,
  failures: string[],
): Promise<void> {
  let waiting = latest_first(exceptions);
  let refused: RefusedMove[] = [];
  for (let pass = 1; pass <= MAX_MOVE_PASSES && waiting.length > 0; pass += 1) {
    refused = await apply_exception_pass(deps, series_id, waiting, time_zone, failures);
    if (refused.length === waiting.length) break;
    waiting = refused.map((move) => move.exception).reverse();
  }
  for (const { exception, refusal } of refused) {
    await attempt(failures, exception_label(exception), async () => {
      throw refusal;
    });
  }
}

function exception_label(exception: Readonly<Record<string, unknown>>): string {
  return `exception ${String(exception['originalStart'])}`;
}

/**
 * Replays a stored series master's cancellations and exceptions onto the series just created
 * from it. Cancellations come first, because Exchange refuses to move a meeting onto a day that
 * still holds another one. Each failure is returned as a message; the series itself stays restored.
 */
export async function replay_recurrence_changes(
  deps: RestoreWriteDeps,
  master: Readonly<Record<string, unknown>>,
  series_id: string,
): Promise<string[]> {
  const zone = zone_of(master);
  const failures: string[] = [];
  const cancelled: unknown = master['cancelledOccurrences'];
  for (const occurrence of Array.isArray(cancelled) ? cancelled : []) {
    const date =
      typeof occurrence === 'string' ? CANCELLED_OCCURRENCE.exec(occurrence)?.[1] : undefined;
    if (date === undefined) continue;
    await attempt(failures, `cancellation on ${date}`, () =>
      apply_cancellation(deps, series_id, date, zone),
    );
  }
  const listed: unknown = master['exceptionOccurrences'];
  const exceptions = Array.isArray(listed) ? listed.filter(is_record) : [];
  await apply_exceptions(deps, series_id, exceptions, zone, failures);
  return failures;
}
