import { describe, expect, it } from 'vitest';
import {
  UnreadableContentError,
  UnreadableObjectsError,
  UnreadableStateError,
} from '@wisecom/atlas-types';
import { in_memory_tenant_context } from '@wisecom/atlas-types/testing/tenant-context/in-memory-tenant-context';
import {
  load_encrypted_json,
  load_encrypted_json_bound_to_key,
  load_encrypted_json_with_etag,
} from '@/services/shared/stored-objects/encrypted-state-reader';

/** Issue #991: a damaged state object names its key and says it is sync state, not backup data. */

const KEY = '_meta/state/owner-b.json';
const key_of = (state: { owner_id: string }): string => `_meta/state/${state.owner_id}.json`;

async function rejection(read: Promise<unknown>): Promise<UnreadableStateError> {
  const err = await read.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  expect(err).toBeInstanceOf(UnreadableStateError);
  return err as UnreadableStateError;
}

describe('UnreadableStateError from the state reader', () => {
  it('names the key of an object that does not decrypt, under the unchanged code', async () => {
    const harness = in_memory_tenant_context();
    harness.set_raw(KEY, Buffer.from('not ciphertext'));

    for (const read of [
      load_encrypted_json(harness.ctx, KEY),
      load_encrypted_json_with_etag(harness.ctx, KEY),
      load_encrypted_json_bound_to_key(harness.ctx, KEY, key_of),
    ]) {
      const err = await rejection(read);
      expect(err.key).toBe(KEY);
      expect(err.unreadable_keys).toEqual([KEY]);
      expect(err.code).toBe('ATLAS_CONTENT_UNREADABLE');
      expect(err.rebuilt_by_full_backup).toBe(false);
      // Existing handlers that treat damaged state as absent still catch it...
      expect(err).toBeInstanceOf(UnreadableContentError);
      // ...and nothing mistakes it for a damaged manifest to quarantine.
      expect(err).not.toBeInstanceOf(UnreadableObjectsError);
    }
  });

  it('names the key of a body that belongs to another owner', async () => {
    const harness = in_memory_tenant_context();
    harness.set_raw(KEY, harness.ctx.encrypt(Buffer.from('{"owner_id":"owner-a"}'), KEY));

    const err = await rejection(load_encrypted_json_bound_to_key(harness.ctx, KEY, key_of));

    expect(err.key).toBe(KEY);
    expect(err.message).toContain('different owner');
  });

  it('carries what the owning repository says about a full backup', async () => {
    const harness = in_memory_tenant_context();
    harness.set_raw(KEY, Buffer.from('not ciphertext'));

    const err = await rejection(
      load_encrypted_json_bound_to_key(harness.ctx, KEY, key_of, { rebuilt_by_full_backup: true }),
    );

    expect(err.rebuilt_by_full_backup).toBe(true);
  });
});
