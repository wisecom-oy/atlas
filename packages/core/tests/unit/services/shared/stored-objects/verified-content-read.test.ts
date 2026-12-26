import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  UnreadableContentError,
  UnsupportedFormatVersionError,
  type TenantContext,
} from '@wisecom/atlas-types';
import { in_memory_tenant_context } from '@wisecom/atlas-types/testing/tenant-context/in-memory-tenant-context';
import {
  read_decrypted_content,
  read_verified_content,
} from '@/services/shared/stored-objects/verified-content-read';

const KEY = 'contacts/data/mailbox/object';
const BYTES = Buffer.from('{"id":"c1"}');

function sha256(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

async function stored(bytes: Buffer) {
  const harness = in_memory_tenant_context();
  await harness.ctx.storage.put(KEY, harness.ctx.encrypt(bytes, KEY));
  return harness;
}

describe('read_decrypted_content', () => {
  it('returns the plaintext whatever checksum the manifest records', async () => {
    const { ctx } = await stored(BYTES);
    await expect(read_decrypted_content(ctx, KEY)).resolves.toEqual(BYTES);
  });

  it('keeps the text of a newer format, which says to upgrade', async () => {
    const { ctx } = await stored(BYTES);
    const newer = new UnsupportedFormatVersionError('Unsupported content envelope version 2');
    const decrypt = (): never => {
      throw newer;
    };
    await expect(read_decrypted_content({ ...ctx, decrypt }, KEY)).rejects.toThrow(
      new UnreadableContentError('Unsupported content envelope version 2'),
    );
  });
});

describe('read_verified_content', () => {
  it('returns the plaintext when it matches its recorded checksum', async () => {
    const { ctx } = await stored(BYTES);
    await expect(read_verified_content(ctx, KEY, sha256(BYTES))).resolves.toEqual(BYTES);
  });

  it('reports a missing object as unreadable content', async () => {
    const { ctx } = in_memory_tenant_context();
    await expect(read_verified_content(ctx, KEY, sha256(BYTES))).rejects.toThrow(
      new UnreadableContentError('object is missing from storage'),
    );
  });

  it('reports a checksum mismatch as unreadable content', async () => {
    const { ctx } = await stored(Buffer.from('replaced'));
    await expect(read_verified_content(ctx, KEY, sha256(BYTES))).rejects.toThrow(
      'object does not match its recorded checksum',
    );
  });

  it('reports ciphertext that fails authentication as unreadable content', async () => {
    const harness = await stored(BYTES);
    const ciphertext = await harness.ctx.storage.get(KEY);
    ciphertext[ciphertext.length - 1] ^= 0xff;
    harness.set_raw(KEY, ciphertext);
    await expect(read_verified_content(harness.ctx, KEY, sha256(BYTES))).rejects.toThrow(
      new UnreadableContentError('object does not decrypt'),
    );
  });

  it('lets any other storage error through, because it says nothing about the object', async () => {
    const { ctx } = await stored(BYTES);
    const outage = Object.assign(new Error('connect ECONNREFUSED'), { name: 'AggregateError' });
    const failing = {
      ...ctx,
      storage: { ...ctx.storage, get: () => Promise.reject(outage) },
    } as unknown as TenantContext;
    await expect(read_verified_content(failing, KEY, sha256(BYTES))).rejects.toBe(outage);
  });
});
