import 'reflect-metadata';

import { describe, expect, it } from 'vitest';
import {
  AuthError,
  type ContactManifestEntry,
  MissingGraphPermissionsError,
} from '@wisecom/atlas-types';
import {
  contact,
  memory_manifests,
} from '@wisecom/atlas-types/testing/contacts/stub-contacts-ports';
import {
  CONTACTS_MAILBOX,
  CONTACTS_SNAPSHOT,
  contacts_snapshot,
  contacts_target,
  SOURCE_CONTACT_TAG_ID,
  stored_contact,
} from '@wisecom/atlas-types/testing/contacts/stub-contacts-snapshots';
import { stub_owner_leases } from '@wisecom/atlas-types/testing/stub-owner-leases';
import { stub_tenant_context } from '@wisecom/atlas-types/testing/tenant-context/stub-tenant-context';
import { tenant_factory_for } from '@wisecom/atlas-types/testing/tenant-context/stub-tenant-context-factory';

import { ContactsRestoreService } from '@/services/restore/restore.service';

const PHOTO = Buffer.from([1, 2, 3]);
const PHOTO_STATE_TAG_ID =
  'String {6f1d5a7e-3c2b-4f8e-9a41-0b7c2d9e5f13} Name AtlasContactPhotoState';

/** One contact with a photo in a snapshot, and a target whose photo upload can be made to fail. */
function harness() {
  const objects: Record<string, Buffer> = {};
  const { ctx } = stub_tenant_context(objects);
  const target = contacts_target();
  const upload = target.connector.upload_contact_photo;
  const entry = stored_contact(objects, 'c1', 'src-default', contact('c1'), PHOTO);
  const h = {
    target,
    entry,
    second_entry: stored_contact(objects, 'c2', 'src-default', contact('c2'), PHOTO),
    upload_failure: undefined as Error | undefined,
    restore: async (entries: ContactManifestEntry[] = [entry]) => {
      const manifests = memory_manifests();
      await manifests.save(ctx, contacts_snapshot(entries));
      const service = new ContactsRestoreService(
        tenant_factory_for(ctx),
        target.connector,
        manifests,
        stub_owner_leases().leases,
      );
      return service.restore_contacts('tenant-1', CONTACTS_MAILBOX, {
        snapshot_id: CONTACTS_SNAPSHOT,
      });
    },
  };
  target.connector.upload_contact_photo = async (...args) => {
    if (h.upload_failure !== undefined) throw h.upload_failure;
    return upload(...args);
  };
  return h;
}

/** A first run whose photo upload failed, after which uploads work again. */
async function restored_without_photo() {
  const h = harness();
  h.upload_failure = new Error('Graph 500');
  const first = await h.restore();
  h.upload_failure = undefined;
  return { ...h, first };
}

/** The value of one extended property on the contact the target's default folder holds. */
function tag_value(h: ReturnType<typeof harness>, id: string): unknown {
  const held = h.target.contacts['f-default']?.[0];
  const tags = held?.['singleValueExtendedProperties'] as { id: string; value: string }[];
  return tags.find((tag) => tag.id === id)?.value;
}

// Issue #1134: a rerun skipped the contact by its source tag and never sent the photo again.
describe('contacts restore after a photo upload failed', () => {
  it('uploads the photo to the same contact on the next run', async () => {
    const h = await restored_without_photo();

    const second = await h.restore();

    expect(h.first.errors).toEqual(['Contact c1 restored without its photo: Graph 500']);
    expect(h.target.created).toHaveLength(1);
    expect(h.target.photos).toEqual([{ contact_id: 'new-1', bytes: PHOTO }]);
    expect(second).toMatchObject({ contacts_restored: 1, contacts_skipped: 0, errors: [] });
  });

  it('skips the contact once its photo is written', async () => {
    const h = await restored_without_photo();
    await h.restore();

    const third = await h.restore();

    expect(h.target.photos).toHaveLength(1);
    expect(third).toMatchObject({ contacts_restored: 0, contacts_skipped: 1, errors: [] });
  });

  it('reports the photo on every run it stays missing', async () => {
    const h = harness();
    h.upload_failure = new Error('Graph 500');
    await h.restore();

    const second = await h.restore();

    expect(second).toMatchObject({ contacts_restored: 0, contacts_skipped: 1 });
    expect(second.errors).toEqual([
      'Contact c1 is already restored, but its photo is still missing: Graph 500',
    ]);
  });

  it('finishes a contact whose run stopped between the create and the upload', async () => {
    const h = harness();
    h.upload_failure = new AuthError('consent revoked');
    await expect(h.restore()).rejects.toBeInstanceOf(AuthError);
    h.upload_failure = undefined;

    await h.restore();

    expect(h.target.created).toHaveLength(1);
    expect(h.target.photos.map((photo) => photo.contact_id)).toEqual(['new-1']);
  });

  it('keeps an edited contact as the user left it and adds only the photo', async () => {
    const h = await restored_without_photo();
    const [held] = h.target.contacts['f-default'] ?? [];
    h.target.contacts['f-default'] = [{ ...held!, displayName: 'Edited' }];

    await h.restore();

    expect(h.target.contacts['f-default']).toHaveLength(1);
    expect(h.target.contacts['f-default'][0]?.['displayName']).toBe('Edited');
    expect(h.target.photos).toHaveLength(1);
  });

  it('never replaces a photo the user added meanwhile', async () => {
    const h = await restored_without_photo();
    const own_photo = Buffer.from([9, 9]);
    h.target.photos.push({ contact_id: 'new-1', bytes: own_photo });

    const second = await h.restore();

    expect(h.target.photos).toEqual([{ contact_id: 'new-1', bytes: own_photo }]);
    expect(second).toMatchObject({ contacts_skipped: 1, errors: [] });
    expect(tag_value(h, PHOTO_STATE_TAG_ID)).toBe('written');
  });

  it('uploads nothing while an attachment on the contact cannot be read as a photo', async () => {
    const h = await restored_without_photo();
    h.target.photos.push({ contact_id: 'new-1', bytes: Buffer.from([9]) });
    h.target.connector.fetch_contact_photo = async () => undefined;

    const second = await h.restore();

    expect(h.target.photos).toHaveLength(1);
    expect(second.errors).toEqual([expect.stringContaining('its photo is still missing')]);
    expect(tag_value(h, PHOTO_STATE_TAG_ID)).toBe('pending');
  });

  it('leaves the contact pending when the restored snapshot holds no photo for it', async () => {
    const h = await restored_without_photo();
    const { photo_storage_key: _key, ...without_photo } = h.entry;

    const second = await h.restore([without_photo]);

    expect(second).toMatchObject({ contacts_skipped: 1, errors: [] });
    expect(tag_value(h, PHOTO_STATE_TAG_ID)).toBe('pending');
  });
});

describe('the tags of a restored contact', () => {
  it('carry the source id and a pending photo from the create, and the photo as written after it', async () => {
    const h = harness();

    await h.restore();

    expect(h.target.created[0]?.payload['singleValueExtendedProperties']).toEqual([
      { id: SOURCE_CONTACT_TAG_ID, value: 'c1' },
      { id: PHOTO_STATE_TAG_ID, value: 'pending' },
    ]);
    expect(tag_value(h, PHOTO_STATE_TAG_ID)).toBe('written');
  });

  it('are read as complete on a contact restored before photos were tracked', async () => {
    const h = harness();
    h.target.contacts['f-default'] = [
      {
        ...contact('old'),
        singleValueExtendedProperties: [{ id: SOURCE_CONTACT_TAG_ID, value: 'c1' }],
      },
    ];

    const result = await h.restore();

    expect(result).toMatchObject({ contacts_restored: 0, contacts_skipped: 1, errors: [] });
    expect(h.target.photos).toEqual([]);
  });

  it('report a photo that was written but could not be marked, and settle it on the next run', async () => {
    const h = harness();
    const update = h.target.connector.update_contact;
    h.target.connector.update_contact = async () => {
      throw new Error('Graph 500');
    };

    const first = await h.restore();
    h.target.connector.update_contact = update;
    const second = await h.restore();

    expect(first.errors).toEqual([
      'Contact c1 has its photo, but it was not marked as complete: Graph 500',
    ]);
    expect(h.target.photos).toHaveLength(1);
    expect(second.errors).toEqual([]);
    expect(tag_value(h, PHOTO_STATE_TAG_ID)).toBe('written');
  });
});

const REFUSED = 'Microsoft Graph refused this write with 403 ErrorAccessDenied';

function refusal(): MissingGraphPermissionsError {
  return new MissingGraphPermissionsError('403', {
    permissions: ['Contacts.ReadWrite'],
    status_code: 403,
    graph_code: 'ErrorAccessDenied',
  });
}

// Issue #1161: one refused item must not end the restore, and a missing grant still must.
describe('a photo write Graph refuses', () => {
  it('fails only its contact when the photo state cannot be written after the upload', async () => {
    const h = harness();
    const update = h.target.connector.update_contact;
    h.target.connector.update_contact = async (...args) => {
      if (args[2] === 'new-1') throw refusal();
      return update(...args);
    };

    const result = await h.restore([h.entry, h.second_entry]);

    expect(result.contacts_restored).toBe(2);
    expect(result.errors).toEqual([
      `Contact c1 has its photo, but it was not marked as complete: ${REFUSED}`,
    ]);
    expect(h.target.photos).toHaveLength(2);
  });

  it('fails only its contact when a rerun uploads the photos that are missing', async () => {
    const h = harness();
    h.upload_failure = new Error('Graph 500');
    await h.restore([h.entry, h.second_entry]);
    h.upload_failure = undefined;
    const upload = h.target.connector.upload_contact_photo;
    h.target.connector.upload_contact_photo = async (...args) => {
      if (args[2] === 'new-1') throw refusal();
      return upload(...args);
    };

    const rerun = await h.restore([h.entry, h.second_entry]);

    expect(rerun.contacts_restored).toBe(1);
    expect(rerun.errors).toEqual([`Contact c1 failed to restore: ${REFUSED}`]);
    expect(h.target.photos.map((photo) => photo.contact_id)).toEqual(['new-2']);
  });

  it('ends a rerun as a missing grant when Graph accepts no write at all', async () => {
    const h = await restored_without_photo();
    h.target.connector.upload_contact_photo = async () => {
      throw refusal();
    };

    await expect(h.restore()).rejects.toBeInstanceOf(MissingGraphPermissionsError);
  });

  it('ends a rerun as a missing grant when the only write is the refused photo state', async () => {
    const h = await restored_without_photo();
    h.target.photos.push({ contact_id: 'new-1', bytes: PHOTO });
    h.target.connector.update_contact = async () => {
      throw refusal();
    };

    await expect(h.restore()).rejects.toBeInstanceOf(MissingGraphPermissionsError);
  });
});
