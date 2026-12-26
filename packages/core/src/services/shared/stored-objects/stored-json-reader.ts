import type { TenantContext } from '@wisecom/atlas-types';
import {
  StorageError,
  UnreadableObjectsError,
  UnsupportedFormatVersionError,
} from '@wisecom/atlas-types';
import { is_absent_object_error } from '@/services/shared/error-classification/absent-object';

/**
 * Reads and decrypts one stored JSON object without a HEAD probe first.
 *
 * Absence returns `undefined`. A failed fetch raises `StorageError`, because it says nothing about
 * the object and a retry may succeed. Ciphertext that fails to decrypt, or plaintext that is not
 * JSON, raises `UnreadableContentError`: the object is damaged and a retry gives the same answer,
 * which is the distinction a listing needs to skip it rather than fail (issue #631).
 */
export async function read_encrypted_json(
  ctx: TenantContext,
  key: string,
  label: string,
): Promise<unknown> {
  // Parsed out here, where the ciphertext and the plaintext bytes can be collected: a large
  // manifest would otherwise exist four times over while it is parsed (issue #1169).
  const text = await read_encrypted_text(ctx, key, label);
  return text === undefined ? undefined : parse_stored_json(text, key, label);
}

/** Fetches and decrypts one stored object as text; undefined when it is absent. */
async function read_encrypted_text(
  ctx: TenantContext,
  key: string,
  label: string,
): Promise<string | undefined> {
  let payload: Buffer;
  try {
    payload = await ctx.storage.get(key);
  } catch (err) {
    if (is_absent_object_error(err)) return undefined;
    throw new StorageError(`Could not read the ${label} at ${key}`, { cause: err });
  }
  return decrypt_stored_text(ctx, key, label, payload);
}

/** Applies the same JSON checks to ciphertext obtained with an ETag. */
export function decode_encrypted_json(
  ctx: TenantContext,
  key: string,
  label: string,
  payload: Buffer,
): unknown {
  return parse_stored_json(decrypt_stored_text(ctx, key, label, payload), key, label);
}

function decrypt_stored_text(
  ctx: TenantContext,
  key: string,
  label: string,
  payload: Buffer,
): string {
  try {
    return ctx.decrypt(payload, key).toString('utf-8');
  } catch (err) {
    // Written by a newer Atlas: intact, so it must fail the read, never be skipped as damage.
    if (err instanceof UnsupportedFormatVersionError) throw err;
    throw unreadable_json(key, label, err);
  }
}

function parse_stored_json(text: string, key: string, label: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch (err) {
    throw unreadable_json(key, label, err);
  }
}

function unreadable_json(key: string, label: string, cause: unknown): UnreadableObjectsError {
  return new UnreadableObjectsError(`The ${label} does not decrypt or parse`, [key], { cause });
}

/** Whether a parsed JSON value is a plain object, the only shape a stored record can have. */
export function is_json_record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
