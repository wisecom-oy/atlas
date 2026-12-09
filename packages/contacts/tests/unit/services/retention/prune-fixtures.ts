import { createHash } from 'node:crypto';
import type {
  ContactManifestEntry,
  ContactsSnapshotManifest,
  TenantContext,
} from '@wisecom/atlas-types';
import { in_memory_tenant_context } from '@wisecom/atlas-types/testing/tenant-context/in-memory-tenant-context';
import {
  in_memory_versioned_storage,
  type InMemoryVersionedStorage,
} from '@wisecom/atlas-types/testing/object-storage/in-memory-versioned-storage';
import { tenant_factory_for } from '@wisecom/atlas-types/testing/tenant-context/stub-tenant-context-factory';
import { stub_owner_leases } from '@wisecom/atlas-types/testing/stub-owner-leases';
import { S3ContactsManifestRepository } from '@/adapters/s3-contacts-manifest-repository.adapter';
import { ContactsSnapshotPruneService } from '@/services/retention/prune.service';
import { contacts_data_key, contacts_photo_key } from '@/services/shared/storage-keys';

export const MAILBOX = '00000000-0000-0000-0000-00000000abcd';

export function day(n: number): Date {
  return new Date(Date.UTC(2026, 0, n));
}

export function snapshot_id(n: number): string {
  return `ct-snap-${day(n).getTime()}-aaaaaa`;
}

/** A bucket with real encryption and object versions, the repository, and the prune service. */
export interface PruneRig {
  readonly ctx: TenantContext;
  readonly bucket: InMemoryVersionedStorage;
  readonly manifests: S3ContactsManifestRepository;
  readonly service: ContactsSnapshotPruneService;
}

export function prune_rig(): PruneRig {
  const harness = in_memory_tenant_context('tenant-1');
  const bucket = in_memory_versioned_storage();
  const ctx: TenantContext = { ...harness.ctx, storage: bucket.storage };
  const manifests = new S3ContactsManifestRepository();
  const service = new ContactsSnapshotPruneService(
    tenant_factory_for(ctx),
    manifests,
    stub_owner_leases().leases,
  );
  return { ctx, bucket, manifests, service };
}

function sha256(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/** Encrypts and stores one object as a backup would, under its content-named key. */
async function put_object(ctx: TenantContext, key: string, bytes: Buffer): Promise<void> {
  await ctx.storage.put(key, ctx.encrypt(bytes, key));
}

/** Stores a contact (and optional photo) and returns the entry a manifest records for it. */
export async function stored_contact(
  ctx: TenantContext,
  contact_id: string,
  body: string,
  photo?: string,
): Promise<ContactManifestEntry> {
  const bytes = Buffer.from(JSON.stringify({ id: contact_id, body }));
  const storage_key = contacts_data_key(MAILBOX, sha256(bytes));
  await put_object(ctx, storage_key, bytes);
  const entry: ContactManifestEntry = {
    contact_id,
    folder_id: 'f-default',
    storage_key,
    checksum: sha256(bytes),
    size_bytes: bytes.length,
  };
  if (photo === undefined) return entry;
  const photo_bytes = Buffer.from(photo);
  const photo_storage_key = contacts_photo_key(MAILBOX, sha256(photo_bytes));
  await put_object(ctx, photo_storage_key, photo_bytes);
  return {
    ...entry,
    photo_storage_key,
    photo_checksum: sha256(photo_bytes),
    photo_size_bytes: photo_bytes.length,
  };
}

/** Saves the manifest of snapshot `n`, holding `entries`, through the real repository. */
export async function save_snapshot(
  rig: PruneRig,
  n: number,
  entries: ContactManifestEntry[],
): Promise<ContactsSnapshotManifest> {
  const manifest: ContactsSnapshotManifest = {
    id: snapshot_id(n),
    tenant_id: 'tenant-1',
    mailbox_id: MAILBOX,
    snapshot_id: snapshot_id(n),
    created_at: day(n).toISOString(),
    total_contacts: entries.length,
    total_size_bytes: entries.reduce((sum, entry) => sum + entry.size_bytes, 0),
    folders: [{ folder_id: 'f-default', display_name: 'Contacts', path: [] }],
    entries,
  };
  await rig.manifests.save(rig.ctx, manifest);
  return manifest;
}

/**
 * Three daily snapshots:
 * - 1: Ada (version 1, with a photo), Bob
 * - 2: Ada (version 2, same photo), Bob
 * - 3: Ada (version 2, same photo), Cy
 */
export async function three_snapshots(rig: PruneRig) {
  const ada_1 = await stored_contact(rig.ctx, 'ada', 'v1', 'photo-a');
  const ada_2 = await stored_contact(rig.ctx, 'ada', 'v2', 'photo-a');
  const bob = await stored_contact(rig.ctx, 'bob', 'v1');
  const cy = await stored_contact(rig.ctx, 'cy', 'v1');
  await save_snapshot(rig, 1, [ada_1, bob]);
  await save_snapshot(rig, 2, [ada_2, bob]);
  await save_snapshot(rig, 3, [ada_2, cy]);
  return { ada_1, ada_2, bob, cy };
}
