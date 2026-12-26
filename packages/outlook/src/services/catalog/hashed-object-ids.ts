import { createHash } from 'node:crypto';
import { HASHED_OBJECT_ID_LENGTH } from '@wisecom/atlas-types';

const HASHED_ID_PATTERN = /^[A-Za-z0-9_-]*$/;

/**
 * Hashes one Graph object ID to the 16 characters a summary row keeps. 96 bits leave the chance of
 * two IDs of one mailbox colliding, and so of a wrong merged count, far below any real risk.
 */
export function hash_object_id(object_id: string): string {
  return createHash('sha256')
    .update(object_id, 'utf8')
    .digest()
    .subarray(0, 12)
    .toString('base64url');
}

/** Hashes each distinct ID once and concatenates the 16-character results. */
export function join_hashed_ids(object_ids: readonly string[]): string {
  return [...new Set(object_ids)].map(hash_object_id).join('');
}

/** Splits concatenated hashed IDs into one string per ID. */
export function split_hashed_ids(joined: string): string[] {
  const ids: string[] = [];
  for (let start = 0; start < joined.length; start += HASHED_OBJECT_ID_LENGTH) {
    ids.push(joined.slice(start, start + HASHED_OBJECT_ID_LENGTH));
  }
  return ids;
}

/** Whether a value is a concatenation of 16-character hashed IDs. */
export function is_hashed_ids(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length % HASHED_OBJECT_ID_LENGTH === 0 &&
    HASHED_ID_PATTERN.test(value)
  );
}
