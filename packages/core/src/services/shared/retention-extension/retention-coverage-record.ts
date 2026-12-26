import type { TenantContext } from '@wisecom/atlas-types';
import { UnreadableContentError } from '@wisecom/atlas-types';
import { UNLOCKED_STATE_WRITE } from '@/services/shared/object-lock/run-object-lock';
import type { ErasedOwner } from '@/services/shared/snapshot-manifests/owner-erasure-record';
import {
  is_json_record,
  read_encrypted_json,
} from '@/services/shared/stored-objects/stored-json-reader';
import { write_encrypted_json } from '@/services/shared/stored-objects/stored-json-writer';
import { logger } from '@/utils/logger';

const LABEL = 'retention coverage record';

/** The owner a coverage record belongs to, exactly as the workload's keys name it. */
export type RetentionOwner = ErasedOwner;

/**
 * States that everything `snapshot_id` references is locked at least until `covered_until`. The
 * next run then looks only at what its snapshot adds, not at every object again.
 */
export interface RetentionCoverage {
  readonly snapshot_id: string;
  /** ISO 8601. */
  readonly covered_until: string;
}

/**
 * The key of an owner's coverage record. It sits under a prefix whose replaced versions the
 * lifecycle rules remove after a day, and which erasing the owner removes.
 */
export function retention_coverage_key({ workload, owner_id }: RetentionOwner): string {
  return workload === 'outlook'
    ? `_meta/outlook-manifests/owners/${owner_id}/retention.json`
    : `${workload}/_meta/${owner_id}/retention.json`;
}

/**
 * Reads the owner's coverage record; undefined when there is none. A damaged record, or one that
 * names another owner, counts as none, which costs one look at every object.
 */
export async function load_retention_coverage(
  ctx: TenantContext,
  owner: RetentionOwner,
): Promise<RetentionCoverage | undefined> {
  const key = retention_coverage_key(owner);
  try {
    const stored = await read_encrypted_json(ctx, key, LABEL);
    return stored === undefined ? undefined : parse_coverage(stored, owner);
  } catch (err) {
    if (!(err instanceof UnreadableContentError)) throw err;
    logger.warn(`The ${LABEL} at ${key} is not readable; every referenced object is checked`);
    return undefined;
  }
}

/** Stores the owner's coverage record, without a lock because later runs replace it. */
export async function save_retention_coverage(
  ctx: TenantContext,
  owner: RetentionOwner,
  coverage: RetentionCoverage,
): Promise<void> {
  await write_encrypted_json(
    ctx,
    {
      key: retention_coverage_key(owner),
      label: LABEL,
      reader_check: (parsed) => {
        if (parse_coverage(parsed, owner) === undefined) throw new Error(`not a ${LABEL}`);
      },
      write: 'overwrite',
      confirm_read_back: false,
      object_lock_policy: UNLOCKED_STATE_WRITE,
    },
    { owner_id: owner.owner_id, ...coverage },
  );
}

/** The body names its owner, because a ciphertext is bound to its directory, not its file name. */
function parse_coverage(value: unknown, owner: RetentionOwner): RetentionCoverage | undefined {
  if (!is_json_record(value) || value.owner_id !== owner.owner_id) return undefined;
  const { snapshot_id, covered_until } = value;
  if (typeof snapshot_id !== 'string' || typeof covered_until !== 'string') return undefined;
  return Number.isNaN(Date.parse(covered_until)) ? undefined : { snapshot_id, covered_until };
}
