import type { ObjectStorage, StorageObjectRetention } from '@wisecom/atlas-types';
import { logger } from '@/utils/logger';

/**
 * Objects read or extended at once. A pass over 100,000 objects spends its time waiting for
 * answers, and a local MinIO gains nothing past 16. The S3 client opens at most 50 connections.
 */
const REQUEST_CONCURRENCY = 32;

/**
 * Failures without a success in between that end the pass. A missing permission or an outage fails
 * every object, and asking for 100,000 more says nothing new.
 */
export const MAX_FAILURES_IN_A_ROW = 50;

/** Objects whose failure is logged by key; the rest are only counted. */
const MAX_LOGGED_FAILURES = 5;

/** The storage calls that read and set one object's retention. */
export interface RetentionStorage {
  readonly read_retention: NonNullable<ObjectStorage['read_retention']>;
  readonly set_retention: NonNullable<ObjectStorage['set_retention']>;
}

/** What became of the objects a pass was given. */
export interface RetentionTally {
  extended: number;
  already_sufficient: number;
  /** Objects refused, and those the pass never reached. */
  failed: number;
  /** Why the first object failed. */
  first_failure: string | undefined;
}

/**
 * Locks objects until at least one instant. Each object's retention is read first: one that is
 * already long enough is left alone, whatever its mode, and one in force keeps its mode, so no
 * lock is shortened and a governance lock never turns into a compliance lock.
 */
export class ObjectRetentionExtender {
  readonly tally: RetentionTally = {
    extended: 0,
    already_sufficient: 0,
    failed: 0,
    first_failure: undefined,
  };
  private _failures_in_a_row = 0;

  /**
   * @param _target The date to reach, and the mode for an object without a lock in force.
   * @param _may_continue Asked before each object. False ends the pass; a throw rejects it.
   */
  constructor(
    private readonly _storage: RetentionStorage,
    private readonly _target: StorageObjectRetention,
    private readonly _may_continue: () => boolean,
  ) {}

  /** Extends every key that needs it, a bounded number at once. */
  async extend(keys: ReadonlySet<string>): Promise<void> {
    const queue = keys.values();
    let reached = 0;
    const work = async (): Promise<void> => {
      while (this._failures_in_a_row < MAX_FAILURES_IN_A_ROW && this._may_continue()) {
        const next = queue.next();
        if (next.done) return;
        reached++;
        await this.extend_one(next.value);
      }
    };
    await Promise.all(Array.from({ length: REQUEST_CONCURRENCY }, work));
    this.tally.failed += keys.size - reached;
  }

  private async extend_one(key: string): Promise<void> {
    try {
      const current = await this._storage.read_retention(key);
      if (current !== undefined && current.retain_until >= this._target.retain_until) {
        this.tally.already_sufficient++;
      } else {
        await this._storage.set_retention(key, {
          mode: mode_in_force(current) ?? this._target.mode,
          retain_until: this._target.retain_until,
        });
        this.tally.extended++;
      }
      this._failures_in_a_row = 0;
    } catch (err) {
      this.note_failure(key, err);
    }
  }

  private note_failure(key: string, err: unknown): void {
    const reason = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
    this.tally.failed++;
    this.tally.first_failure ??= reason;
    this._failures_in_a_row++;
    if (this.tally.failed <= MAX_LOGGED_FAILURES) {
      logger.warn(`Could not extend the retention of ${key}: ${reason}`);
    }
  }
}

function mode_in_force(
  retention: StorageObjectRetention | undefined,
): StorageObjectRetention['mode'] | undefined {
  if (retention === undefined || retention.retain_until.getTime() <= Date.now()) return undefined;
  return retention.mode;
}
