import type {
  ObjectLockMode,
  ObjectLockPolicy,
  ObjectLockRequest,
} from '@wisecom/atlas-types/ports/backup/use-case.port';

/**
 * Parsed Object Lock settings shared by every adapter (CLI flags, SDK options).
 * `retention_days` absent means no locking was requested.
 */
export interface ObjectLockSettings {
  retention_days?: number | undefined;
  lock_mode?: string | undefined;
  /** Also extend the retention of reused objects; see `ObjectLockRequest.extend_retention`. */
  extend_retention?: boolean | undefined;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * How far apart the retain-until instants of runs that extend retention lie, so that an unchanged
 * object is extended once per step instead of once per run (issue #1214).
 *
 * For 100,000 objects one extension is 100,000 `PutObjectRetention` requests, billed as PUTs. Daily
 * steps would cost thirty times what these do, and a longer step keeps locks longer than asked.
 */
export const RETENTION_EXTENSION_STEP_DAYS = 30;

/** Builds an ObjectLockRequest; undefined when no retention was requested. */
export function build_object_lock_request(
  settings: ObjectLockSettings,
): ObjectLockRequest | undefined {
  if (!settings.retention_days) {
    return undefined;
  }
  return {
    mode: parse_object_lock_mode(settings.lock_mode, 'GOVERNANCE'),
    retention_days: settings.retention_days,
    ...(settings.extend_retention === true && { extend_retention: true }),
  };
}

/** Builds an ObjectLockPolicy; undefined when no retention was requested. */
export function build_object_lock_policy(
  settings: ObjectLockSettings,
): ObjectLockPolicy | undefined {
  if (!settings.retention_days) {
    return undefined;
  }
  return {
    mode: parse_object_lock_mode(settings.lock_mode, 'GOVERNANCE'),
    retain_until: compute_retain_until_utc(settings.retention_days),
  };
}

/** Parses a lock mode string into an ObjectLockMode, falling back to default_mode. */
export function parse_object_lock_mode(
  raw_mode?: string,
  default_mode?: ObjectLockMode,
): ObjectLockMode | undefined {
  if (!raw_mode) return default_mode;
  const normalized = raw_mode.trim().toUpperCase();
  if (normalized === 'GOVERNANCE') return 'GOVERNANCE';
  if (normalized === 'COMPLIANCE') return 'COMPLIANCE';
  throw new Error(`Invalid object lock mode "${raw_mode}". Expected "governance" or "compliance".`);
}

/** Computes the retain-until timestamp (UTC ISO 8601) for a retention period in days. */
export function compute_retain_until_utc(retention_days: number): string {
  return new Date(Date.now() + retention_days * DAY_MS).toISOString();
}

/**
 * Computes the retain-until timestamp of a run that extends retention: the retention period,
 * rounded up to the next step. A step is never longer than the period itself, so a short period is
 * at most doubled. Runs within one step get the same instant and find their objects locked.
 */
export function compute_stepped_retain_until_utc(retention_days: number): string {
  const step_ms = Math.min(retention_days, RETENTION_EXTENSION_STEP_DAYS) * DAY_MS;
  const needed_ms = Date.now() + retention_days * DAY_MS;
  return new Date(Math.ceil(needed_ms / step_ms) * step_ms).toISOString();
}
