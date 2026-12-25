import 'reflect-metadata';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ContactsConnector } from '@wisecom/atlas-types';
import {
  contact,
  fake_connector,
  folder,
} from '@wisecom/atlas-types/testing/contacts/stub-contacts-ports';
import { stub_owner_leases } from '@wisecom/atlas-types/testing/stub-owner-leases';
import {
  ALL_ITEMS,
  back_up_after_killed_erasures,
  back_up_with_retained_head,
} from '@wisecom/atlas-types/testing/tenant-context/erased-owner-drill';
import { versioned_tenant_bucket } from '@wisecom/atlas-types/testing/tenant-context/versioned-tenant-bucket';
import { S3ContactsDeltaCursorRepository } from '@/adapters/s3-contacts-delta-cursor-repository.adapter';
import { S3ContactsManifestRepository } from '@/adapters/s3-contacts-manifest-repository.adapter';
import { ContactsBackupService } from '@/services/backup/backup.service';
import { ContactsDeletionService } from '@/services/deletion/deletion.service';
import { ContactsStatusService } from '@/services/status/status.service';

/**
 * Issue #1154: Object Lock kept the head manifest through a mailbox deletion. The next backup
 * carried its entries over, although the deletion had removed the payloads of the unlocked ones.
 */
const TENANT = 'tenant-test';
const MAILBOX = '00000000-0000-0000-0000-00000000abcd';

function rig() {
  const bucket = versioned_tenant_bucket(TENANT);
  const contacts: string[] = [];
  const links: (string | undefined)[] = [];
  const fake = fake_connector();
  fake.script.folders = [folder('f-default', 'Contacts')];
  const connector: ContactsConnector = {
    ...fake.connector,
    list_contact_ids_with_attachments: async () => new Set<string>(),
    fetch_contact_delta: async (_mailbox, _folder, link) => {
      links.push(link);
      const since = link === undefined ? 0 : Number(link.split(':')[1]);
      return {
        upserted: contacts.slice(since).map((id) => contact(id)),
        removed_ids: [],
        delta_link: `link:${contacts.length}`,
        reset: false,
      };
    },
  };
  const manifests = new S3ContactsManifestRepository();
  const cursors = new S3ContactsDeltaCursorRepository();
  const { leases } = stub_owner_leases();
  const backups = new ContactsBackupService(bucket.factory, connector, manifests, cursors, leases);
  const deletion = new ContactsDeletionService(bucket.factory, leases);
  const status = new ContactsStatusService(bucket.factory, connector, manifests, cursors);
  return {
    bucket,
    links,
    add_item: (id: string) => void contacts.push(id),
    back_up: async (force_full = false) => {
      vi.advanceTimersByTime(1000);
      const result = await backups.backup_contacts(TENANT, MAILBOX, { force_full });
      return result.snapshot?.snapshot_id;
    },
    erase: () => deletion.delete_mailbox_data(TENANT, MAILBOX),
    delete_snapshot: (id: string) => deletion.delete_snapshot(TENANT, MAILBOX, id),
    status: () => status.check_contacts_status(TENANT, MAILBOX),
    restorable: async () => {
      const { manifest } = await manifests.find_latest_readable(bucket.ctx, MAILBOX);
      const found: string[] = [];
      for (const entry of manifest?.entries ?? []) {
        if (await bucket.storage.exists(entry.storage_key)) found.push(entry.contact_id);
      }
      return found.sort();
    },
  };
}

// Snapshots are ordered by the time in their id, so every run gets a second of its own.
beforeEach(() => vi.useFakeTimers({ toFake: ['Date'] }));
afterEach(() => vi.useRealTimers());

describe('a contacts backup after a mailbox deletion that kept the head manifest', () => {
  it('reads every folder in full, and its snapshot restores every contact', async () => {
    const h = rig();
    await back_up_with_retained_head(h);
    expect(await h.erase()).toMatchObject({ retained_manifests: 1, deleted_manifests: 1 });

    expect(await h.back_up()).toBeDefined();

    expect(h.links.at(-1)).toBeUndefined();
    expect(await h.restorable()).toEqual(ALL_ITEMS);
  });

  it('resumes again on the run after the full one', async () => {
    const h = rig();
    await back_up_with_retained_head(h);
    await h.erase();
    await h.back_up();

    expect(await h.back_up()).toBeUndefined();

    expect(h.links.at(-1)).toBe('link:4');
  });

  it('reads in full again when the snapshot written after the deletion is deleted', async () => {
    const h = rig();
    await back_up_with_retained_head(h);
    await h.erase();
    await h.delete_snapshot((await h.back_up()) ?? '');

    await h.back_up();

    expect(await h.restorable()).toEqual(ALL_ITEMS);
  });

  it('restores every contact after a deletion killed at any write', async () => {
    const runs = await back_up_after_killed_erasures(rig);

    expect(runs.length).toBeGreaterThan(3);
    expect(runs.filter((run) => run.restorable.join() !== ALL_ITEMS.join())).toEqual([]);
  });

  it('reports every folder as not backed up until that backup ran', async () => {
    const h = rig();
    await back_up_with_retained_head(h);
    await h.erase();

    expect((await h.status()).is_up_to_date).toBe(false);
    await h.back_up();
    expect((await h.status()).is_up_to_date).toBe(true);
  });
});

describe('a forced full contacts backup of an unchanged mailbox', () => {
  it('writes a new snapshot that restores every contact', async () => {
    const h = rig();
    const first = await back_up_with_retained_head(h);

    const forced = await h.back_up(true);

    expect(forced).toBeDefined();
    expect(forced).not.toBe(first);
    expect(await h.restorable()).toEqual(ALL_ITEMS);
  });
});
