import 'reflect-metadata';

import { describe, expect, it } from 'vitest';
import { NotFoundError, UnreadableObjectsError, type TenantContext } from '@wisecom/atlas-types';
import { memory_manifests } from '@wisecom/atlas-types/testing/contacts/stub-contacts-ports';
import { tenant_factory_for } from '@wisecom/atlas-types/testing/tenant-context/stub-tenant-context-factory';
import {
  CONTACTS_MAILBOX,
  CONTACTS_SNAPSHOT,
  contacts_snapshot,
  stored_contact,
} from '@wisecom/atlas-types/testing/contacts/stub-contacts-snapshots';
import { stub_tenant_context } from '@wisecom/atlas-types/testing/tenant-context/stub-tenant-context';
import { ContactsCatalogService } from '@/services/catalog/catalog.service';

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x01]);
const ADA = { id: 'c-ada', displayName: 'Ada', yomiGivenName: 'エイダ' };

function rig() {
  const { ctx, objects } = stub_tenant_context();
  const manifests = memory_manifests();
  manifests.saved.push(
    contacts_snapshot([
      { ...stored_contact(objects, 'c-ada', 'src-sub', ADA, JPEG), display_name: 'Ada' },
      stored_contact(objects, 'c-bob', 'src-default', { id: 'c-bob' }),
    ]),
  );
  const writes: string[] = [];
  const watched = {
    ...ctx,
    storage: {
      ...ctx.storage,
      put: async (key: string) => {
        writes.push(key);
      },
    },
  } as unknown as TenantContext;
  const service = new ContactsCatalogService(tenant_factory_for(watched), manifests);
  return { service, objects, manifests, writes };
}

describe('ContactsCatalogService reads', () => {
  it('returns a stored contact as Graph returned it, with its folder, and writes nothing', async () => {
    const { service, writes } = rig();

    const read = await service.read_contact(
      'tenant-1',
      CONTACTS_MAILBOX,
      CONTACTS_SNAPSHOT,
      'c-ada',
    );

    expect(read).toEqual({
      snapshot_id: CONTACTS_SNAPSHOT,
      contact_id: 'c-ada',
      folder_id: 'src-sub',
      folder_path: ['Sub'],
      display_name: 'Ada',
      has_photo: true,
      contact: ADA,
    });
    expect(writes).toEqual([]);
  });

  it('returns a stored photo with the type its bytes show', async () => {
    const { service } = rig();

    const photo = await service.read_contact_photo(
      'tenant-1',
      CONTACTS_MAILBOX,
      CONTACTS_SNAPSHOT,
      'c-ada',
    );

    expect(photo).toEqual({
      snapshot_id: CONTACTS_SNAPSHOT,
      contact_id: 'c-ada',
      content_type: 'image/jpeg',
      content: JPEG,
    });
  });

  it('rejects with NotFoundError for a contact, photo or snapshot the backup does not hold', async () => {
    const { service } = rig();
    const read = (snapshot: string, contact: string) =>
      service.read_contact('tenant-1', CONTACTS_MAILBOX, snapshot, contact);

    await expect(read(CONTACTS_SNAPSHOT, 'c-none')).rejects.toBeInstanceOf(NotFoundError);
    await expect(read('ct-snap-none', 'c-ada')).rejects.toBeInstanceOf(NotFoundError);
    await expect(
      service.read_contact_photo('tenant-1', CONTACTS_MAILBOX, CONTACTS_SNAPSHOT, 'c-bob'),
    ).rejects.toThrow(/has no photo/);
  });

  it('names the key of a damaged contact and still reads the others', async () => {
    const { service, objects, manifests } = rig();
    const ada = manifests.saved[0]?.entries.find((entry) => entry.contact_id === 'c-ada');
    objects[ada?.storage_key ?? ''] = Buffer.from('tampered');

    const err = await service
      .read_contact('tenant-1', CONTACTS_MAILBOX, CONTACTS_SNAPSHOT, 'c-ada')
      .catch((reason: unknown) => reason);

    expect(err).toBeInstanceOf(UnreadableObjectsError);
    expect((err as UnreadableObjectsError).unreadable_keys).toEqual([ada?.storage_key]);
    await expect(
      service.read_contact('tenant-1', CONTACTS_MAILBOX, CONTACTS_SNAPSHOT, 'c-bob'),
    ).resolves.toMatchObject({ contact: { id: 'c-bob' } });
  });
});
