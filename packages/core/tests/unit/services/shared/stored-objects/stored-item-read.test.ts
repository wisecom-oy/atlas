import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { UnreadableObjectsError, type TenantContext } from '@wisecom/atlas-types';
import { in_memory_tenant_context } from '@wisecom/atlas-types/testing/tenant-context/in-memory-tenant-context';
import {
  read_stored_item,
  read_stored_json_object,
} from '@/services/shared/stored-objects/stored-item-read';

const KEY = 'calendar/data/mailbox/object';

function sha256(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

async function stored(bytes: Buffer) {
  const harness = in_memory_tenant_context();
  await harness.ctx.storage.put(KEY, harness.ctx.encrypt(bytes, KEY));
  return harness;
}

/** The error a read rejects with, asserted to name exactly the key. */
async function unreadable_error(read: Promise<unknown>): Promise<UnreadableObjectsError> {
  const err = await read.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  expect(err).toBeInstanceOf(UnreadableObjectsError);
  expect((err as UnreadableObjectsError).unreadable_keys).toEqual([KEY]);
  return err as UnreadableObjectsError;
}

describe('read_stored_item', () => {
  const bytes = Buffer.from('{"id":"e1"}');

  it('returns the plaintext when it matches the recorded checksum', async () => {
    const { ctx } = await stored(bytes);
    await expect(read_stored_item(ctx, KEY, sha256(bytes))).resolves.toEqual(bytes);
  });

  it('names the key of an object the snapshot lists but storage does not hold', async () => {
    const { ctx } = in_memory_tenant_context();
    const err = await unreadable_error(read_stored_item(ctx, KEY, sha256(bytes)));
    expect(err.message).toContain('is missing');
  });

  it('names the key of ciphertext that fails authentication', async () => {
    const harness = await stored(bytes);
    const ciphertext = await harness.ctx.storage.get(KEY);
    ciphertext[ciphertext.length - 1] ^= 0xff;
    harness.set_raw(KEY, ciphertext);
    const err = await unreadable_error(read_stored_item(harness.ctx, KEY, sha256(bytes)));
    expect(err.message).toContain('does not decrypt');
  });

  it('names the key of content that does not match its checksum', async () => {
    const { ctx } = await stored(Buffer.from('replaced'));
    const err = await unreadable_error(read_stored_item(ctx, KEY, sha256(bytes)));
    expect(err.message).toContain('does not match its recorded checksum');
  });

  it('lets any other storage error through unchanged', async () => {
    const { ctx } = await stored(bytes);
    const outage = Object.assign(new Error('connect ECONNREFUSED'), { name: 'AggregateError' });
    const failing = {
      ...ctx,
      storage: { ...ctx.storage, get: () => Promise.reject(outage) },
    } as unknown as TenantContext;
    await expect(read_stored_item(failing, KEY, sha256(bytes))).rejects.toBe(outage);
  });
});

describe('read_stored_json_object', () => {
  it('parses a stored JSON object', async () => {
    const bytes = Buffer.from('{"id":"e1","subject":"Planning"}');
    const { ctx } = await stored(bytes);
    await expect(read_stored_json_object(ctx, KEY, sha256(bytes))).resolves.toEqual({
      id: 'e1',
      subject: 'Planning',
    });
  });

  it('names the key of stored bytes that are not a JSON object', async () => {
    for (const body of ['not json', '[1,2]', 'null']) {
      const bytes = Buffer.from(body);
      const { ctx } = await stored(bytes);
      await unreadable_error(read_stored_json_object(ctx, KEY, sha256(bytes)));
    }
  });
});
