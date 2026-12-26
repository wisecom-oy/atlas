import 'reflect-metadata';

import {
  StorageUnavailableError,
  type ContactsRestoreOptions,
  type ContactsRestoreResult,
} from '@wisecom/atlas-types';
import { logger } from '@wisecom/atlas-core/utils/logger';
import {
  contact,
  memory_manifests,
} from '@wisecom/atlas-types/testing/contacts/stub-contacts-ports';
import {
  CONTACTS_MAILBOX,
  CONTACTS_SNAPSHOT,
  contacts_snapshot,
  contacts_target,
  stored_contact,
} from '@wisecom/atlas-types/testing/contacts/stub-contacts-snapshots';
import { stub_owner_leases } from '@wisecom/atlas-types/testing/stub-owner-leases';
import { stub_tenant_context } from '@wisecom/atlas-types/testing/tenant-context/stub-tenant-context';
import { tenant_factory_for } from '@wisecom/atlas-types/testing/tenant-context/stub-tenant-context-factory';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ContactsRestoreService } from '@/services/restore/restore.service';

/**
 * Issue #1230: a storage failure ends a contacts restore. It is not a bad photo, so the contact is
 * not created without one.
 */

const UNREACHABLE = new StorageUnavailableError('S3 GetObject got no answer after 3 attempt(s)', 3);
const PHOTO = Buffer.from([1, 2, 3]);

/** What a connection to storage or to Graph raises when it breaks mid-body. */
function dropped_connection(): Error {
  return Object.assign(new Error('aborted'), { code: 'ECONNRESET' });
}

let warnings: string[];

beforeEach(() => {
  warnings = [];
  vi.spyOn(logger, 'warn').mockImplementation((text) => void warnings.push(text));
});

afterEach(() => {
  vi.restoreAllMocks();
});

/** Three contacts, the second with a photo, and a storage whose reads can be made to fail. */
async function harness() {
  const objects: Record<string, Buffer> = {};
  const { ctx } = stub_tenant_context(objects);
  const target = contacts_target();
  const entries = [
    stored_contact(objects, 'c1', 'src-default', contact('c1')),
    stored_contact(objects, 'c2', 'src-default', contact('c2'), PHOTO),
    stored_contact(objects, 'c3', 'src-default', contact('c3')),
  ];
  const manifests = memory_manifests();
  await manifests.save(ctx, contacts_snapshot(entries));
  const leases = stub_owner_leases();
  const service = new ContactsRestoreService(
    tenant_factory_for(ctx),
    target.connector,
    manifests,
    leases.leases,
  );
  const failures = new Map<string, () => Error>();
  const read = ctx.storage.get.bind(ctx.storage);
  ctx.storage.get = async (key): Promise<Buffer> => {
    const failure = failures.get(key);
    if (failure) throw failure();
    return read(key);
  };
  return {
    objects,
    target,
    leases,
    failures,
    contact_key: entries[1]!.storage_key,
    photo_key: entries[1]!.photo_storage_key!,
    restore: (options: Partial<ContactsRestoreOptions> = {}): Promise<ContactsRestoreResult> =>
      service.restore_contacts('tenant-1', CONTACTS_MAILBOX, {
        snapshot_id: CONTACTS_SNAPSHOT,
        ...options,
      }),
  };
}

/** A target that holds all three contacts, the second without its photo. */
async function restored_without_photo() {
  const h = await harness();
  const upload = h.target.connector.upload_contact_photo;
  h.target.connector.upload_contact_photo = async (): Promise<void> => {
    throw new Error('Graph 500');
  };
  await h.restore();
  h.target.connector.upload_contact_photo = upload;
  return h;
}

describe('contacts restore when storage fails (issue #1230)', () => {
  it.each(['contact_key', 'photo_key'] as const)('stops at the read of the %s', async (which) => {
    const h = await harness();
    h.failures.set(h[which], () => UNREACHABLE);

    await expect(h.restore()).rejects.toBe(UNREACHABLE);

    expect(h.target.created).toHaveLength(1);
    expect(warnings).toContain(
      'Contacts restore stopped after 1 contact(s) restored: the backup storage could not be read.',
    );
    expect(h.leases.held()).toBe(0);
  });

  it('restores the contact that was cut short on a rerun, without a duplicate', async () => {
    const h = await harness();
    h.failures.set(h.photo_key, () => UNREACHABLE);
    await h.restore().catch(() => undefined);
    h.failures.clear();

    const rerun = await h.restore();

    expect(rerun).toMatchObject({ contacts_restored: 2, contacts_skipped: 1, errors: [] });
    expect(h.target.created).toHaveLength(3);
    expect(h.target.photos).toEqual([{ contact_id: 'new-2', bytes: PHOTO }]);
  });

  it('stops while it finishes a photo an earlier run left out, and a rerun still finishes it', async () => {
    const h = await restored_without_photo();
    h.failures.set(h.photo_key, () => UNREACHABLE);

    await expect(h.restore()).rejects.toBe(UNREACHABLE);
    h.failures.clear();
    const rerun = await h.restore();

    expect(rerun).toMatchObject({ contacts_restored: 1, errors: [] });
    expect(h.target.created).toHaveLength(3);
    expect(h.target.photos).toHaveLength(1);
  });

  it('names storage when the connection breaks while a photo is read', async () => {
    const h = await harness();
    h.failures.set(h.photo_key, dropped_connection);

    await expect(h.restore()).rejects.toBeInstanceOf(StorageUnavailableError);
  });

  it('ends on a storage 403 with the S3 error, not with a missing Graph grant', async () => {
    const h = await harness();
    const refused = Object.assign(new Error('Access Denied'), {
      name: 'AccessDenied',
      $metadata: { httpStatusCode: 403 },
    });
    h.failures.set(h.photo_key, () => refused);

    await expect(h.restore()).rejects.toBe(refused);
  });

  it('reports Ctrl+C during a read as an interrupt', async () => {
    const h = await harness();
    const controller = new AbortController();
    h.failures.set(h.photo_key, () => {
      controller.abort(new Error('Run interrupted by Ctrl+C'));
      return UNREACHABLE;
    });

    const result = await h.restore({ abort_signal: controller.signal });

    expect(result).toMatchObject({ interrupted: true, contacts_restored: 1, errors: [] });
    expect(h.target.created).toHaveLength(1);
  });
});

describe('contacts restore of a damaged object, and of a failing Graph', () => {
  it('restores the contact without the photo that is damaged', async () => {
    const h = await harness();
    h.objects[h.photo_key] = Buffer.from('other bytes');

    const result = await h.restore();

    expect(result.contacts_restored).toBe(3);
    expect(result.errors).toEqual([
      'Contact c2 restored without its photo: Contact photo failed its checksum',
    ]);
  });

  it('fails only the contact whose object is missing', async () => {
    const h = await harness();
    h.failures.set(h.contact_key, () =>
      Object.assign(new Error('The specified key does not exist.'), { name: 'NoSuchKey' }),
    );

    const result = await h.restore();

    expect(result.contacts_restored).toBe(2);
    expect(result.errors).toEqual([
      'Contact c2 failed to restore: The specified key does not exist.',
    ]);
  });

  it('fails only the photo whose upload Graph dropped', async () => {
    const h = await harness();
    h.target.connector.upload_contact_photo = async (): Promise<void> => {
      throw dropped_connection();
    };

    const result = await h.restore();

    expect(result.contacts_restored).toBe(3);
    expect(result.errors).toEqual(['Contact c2 restored without its photo: aborted']);
  });
});
