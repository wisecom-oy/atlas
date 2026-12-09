import { PassThrough } from 'node:stream';
import type { ContactManifestEntry } from '@wisecom/atlas-types';
import {
  memory_manifests,
  type MemoryManifests,
} from '@wisecom/atlas-types/testing/contacts/stub-contacts-ports';
import { tenant_factory_for } from '@wisecom/atlas-types/testing/tenant-context/stub-tenant-context-factory';
import {
  contacts_snapshot,
  stored_contact,
} from '@wisecom/atlas-types/testing/contacts/stub-contacts-snapshots';
import { stub_tenant_context } from '@wisecom/atlas-types/testing/tenant-context/stub-tenant-context';
import { read_zip_entries } from '@wisecom/atlas-types/testing/zip-entry-reader';
import { ContactsSaveService } from '@/services/save/save.service';

export const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x01, 0x02, 0x03]);

/** A save service over an in-memory bucket, with the bucket and manifests it reads. */
export interface ContactsSaveRig {
  readonly service: ContactsSaveService;
  readonly objects: Record<string, Buffer>;
  readonly manifests: MemoryManifests;
}

/** Stores the snapshot `build` returns entries for, then builds the service over it. */
export function contacts_save_rig(
  build: (objects: Record<string, Buffer>) => ContactManifestEntry[],
): ContactsSaveRig {
  const { ctx, objects } = stub_tenant_context();
  const manifests = memory_manifests();
  manifests.saved.push(contacts_snapshot(build(objects)));
  return {
    service: new ContactsSaveService(tenant_factory_for(ctx), manifests),
    objects,
    manifests,
  };
}

/** `Ada` in the default folder with a photo, and `Bob` in `Sub` without one. */
export function two_contacts(objects: Record<string, Buffer>): ContactManifestEntry[] {
  return [
    {
      ...stored_contact(objects, 'c-bob', 'src-sub', { id: 'c-bob', displayName: 'Bob' }),
      display_name: 'Bob',
    },
    {
      ...stored_contact(objects, 'c-ada', 'src-default', { id: 'c-ada', displayName: 'Ada' }, JPEG),
      display_name: 'Ada',
    },
  ];
}

/** A stream that collects what is written to it. */
export function collecting_stream(): { stream: PassThrough; body: Promise<Buffer> } {
  const stream = new PassThrough();
  const chunks: Buffer[] = [];
  const { promise, resolve, reject } = Promise.withResolvers<Buffer>();
  stream.on('data', (chunk: Buffer) => chunks.push(chunk));
  stream.on('end', () => resolve(Buffer.concat(chunks)));
  stream.on('error', reject);
  return { stream, body: promise };
}

/** The archive's entries, keyed by path. */
export function entries_of(zip: Buffer): Map<string, Buffer> {
  return read_zip_entries(zip);
}

/** The parsed `contacts.json` of an archive. */
export function index_of(entries: Map<string, Buffer>): Record<string, unknown> {
  return JSON.parse(entries.get('contacts.json')?.toString('utf8') ?? 'null') as Record<
    string,
    unknown
  >;
}
