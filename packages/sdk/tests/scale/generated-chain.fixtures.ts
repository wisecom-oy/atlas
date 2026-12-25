import { createHash } from 'node:crypto';
import { Writable } from 'node:stream';
import { in_memory_tenant_context } from '@wisecom/atlas-types/testing/tenant-context/in-memory-tenant-context';
import type { TenantContext } from '@wisecom/atlas-types';

/**
 * A chain that holds 500,000 entries, of which 24,000 are what the newest snapshot contains: every
 * manifest records 20,000 items, most of them recorded by the one before it too. Reading it into
 * memory whole takes more than twice the heap these tests run in (issue #1169).
 */
export const MANIFESTS = 25;
export const ENTRIES_PER_MANIFEST = 20_000;
/** Items each manifest is the first to record. */
const NEW_PER_MANIFEST = 200;
/** Items the newest manifest records as deleted. */
const DELETED = 800;
export const LIVE = ENTRIES_PER_MANIFEST + (MANIFESTS - 1) * NEW_PER_MANIFEST - DELETED;

const CONTENT = Buffer.from(
  'From: a@example.com\r\nTo: b@example.com\r\nSubject: x\r\nContent-Type: text/plain\r\n\r\nhello\r\n',
);
export const CONTENT_CHECKSUM = createHash('sha256').update(CONTENT).digest('hex');

/** When the manifest was taken, a day after the one before it. */
export function taken_at(manifest: number): Date {
  return new Date(Date.UTC(2026, 0, 1 + manifest));
}

function first_item_of(manifest: number): number {
  return manifest * NEW_PER_MANIFEST;
}

/** The numbers of the items a manifest records. */
export function items_of(manifest: number): number[] {
  const first = first_item_of(manifest);
  return Array.from({ length: ENTRIES_PER_MANIFEST }, (_, i) => first + i);
}

/** Whether a manifest records an item as deleted, which only the newest one does. */
export function is_deleted_in(manifest: number, item: number): boolean {
  return manifest === MANIFESTS - 1 && item < first_item_of(manifest) + DELETED;
}

/** A string of the length Graph gives its IDs, unique to `seed`. */
export function graph_id(seed: string, length: number): string {
  return createHash('sha512').update(seed).digest('base64url').repeat(2).slice(0, length);
}

/** A bucket whose stored content is one message, encrypted when read rather than kept. */
export function bucket_with_content(): TenantContext {
  const { ctx } = in_memory_tenant_context();
  const { storage } = ctx;
  const get = async (key: string): Promise<Buffer> =>
    key.includes('data/') ? ctx.encrypt(CONTENT, key) : storage.get(key);
  return { ...ctx, storage: { ...storage, get } };
}

/** An archive destination that keeps nothing. */
export function discarding_stream(): Writable {
  return new Writable({ write: (_chunk, _encoding, done) => done() });
}
