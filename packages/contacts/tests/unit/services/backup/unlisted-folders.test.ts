import 'reflect-metadata';

import { describe, expect, it } from 'vitest';
import { AuthError, GraphUnavailableError } from '@wisecom/atlas-types';
import {
  contact,
  fake_connector,
  folder,
  memory_cursors,
  memory_manifests,
} from '@wisecom/atlas-types/testing/contacts/stub-contacts-ports';
import { tenant_factory_for } from '@wisecom/atlas-types/testing/tenant-context/stub-tenant-context-factory';
import { stub_tenant_context } from '@wisecom/atlas-types/testing/tenant-context/stub-tenant-context';
import { stub_owner_leases } from '@wisecom/atlas-types/testing/stub-owner-leases';

import { ContactsBackupService } from '@/services/backup/backup.service';

/**
 * Issue #1131: a contact folder the listing left out was taken as deleted. The next snapshot
 * recorded every contact in it as removed and the run reported HEALTHY.
 */

const MAILBOX = '00000000-0000-0000-0000-00000000abcd';

function delta(link: string, upserted = [] as ReturnType<typeof contact>[]) {
  return { upserted, removed_ids: [], delta_link: link, reset: false };
}

/** A first run over the default folder and `Sub`, one contact each; the second run reads no changes. */
async function backed_up_twice_ready() {
  const fake = fake_connector();
  const manifests = memory_manifests();
  const cursors = memory_cursors();
  const service = new ContactsBackupService(
    tenant_factory_for(stub_tenant_context().ctx),
    fake.connector,
    manifests,
    cursors,
    stub_owner_leases().leases,
  );
  const run = () => service.backup_contacts('tenant-1', MAILBOX, {});
  fake.script.deltas = {
    'f-default': delta('default-1', [contact('c-default')]),
    'f-sub': delta('sub-1', [contact('c-sub')]),
  };
  await run();
  fake.script.deltas = { 'f-default': delta('default-2'), 'f-sub': delta('sub-2') };
  return { ...fake, manifests, cursors, run };
}

const ONLY_DEFAULT = [folder('f-default', 'Contacts')];

describe('contacts backup when the listing leaves out a backed-up folder (#1131)', () => {
  it('records its contacts as removed only after a direct read confirms it gone', async () => {
    const h = await backed_up_twice_ready();
    h.script.folders = ONLY_DEFAULT;

    const result = await h.run();

    expect(h.found_folders).toEqual(['f-sub']);
    expect(result.snapshot?.entries.map((e) => e.contact_id)).toEqual(['c-default']);
    expect(result.summary).toMatchObject({ contacts_removed: 1, healthy: true, warnings: [] });
  });

  it('backs up a folder the listing left out that still exists, and warns', async () => {
    const h = await backed_up_twice_ready();
    h.script.folders = ONLY_DEFAULT;
    h.script.unlisted_folders = [folder('f-sub', 'Sub', ['Sub'])];

    const result = await h.run();

    expect(h.delta_calls.at(-1)).toEqual({ folder_id: 'f-sub', delta_link: 'sub-1' });
    expect(result.snapshot).toBeUndefined();
    expect(result.summary).toMatchObject({ contacts_removed: 0, healthy: true });
    expect(result.summary.warnings).toEqual([
      "Contacts folder Sub was missing from Microsoft Graph's listing, but a direct read found it",
    ]);
    expect(h.cursors.saved.at(-1)?.delta_link_by_folder).toEqual({
      'f-default': 'default-2',
      'f-sub': 'sub-2',
    });
  });

  it('keeps its record and contacts and reports the run partial when the read fails', async () => {
    const h = await backed_up_twice_ready();
    h.script.folders = ONLY_DEFAULT;
    h.connector.find_contact_folder = async () => {
      throw new GraphUnavailableError('kept answering 400', { retries: 2, elapsed_ms: 6_000 });
    };
    h.script.deltas['f-default'] = delta('default-3', [contact('c-default-2')]);

    const result = await h.run();

    expect(result.snapshot?.entries.map((e) => e.contact_id).sort()).toEqual([
      'c-default',
      'c-default-2',
      'c-sub',
    ]);
    expect(result.snapshot?.folders.map((f) => f.folder_id)).toEqual(['f-default', 'f-sub']);
    expect(result.summary).toMatchObject({ contacts_removed: 0, healthy: false });
    expect(result.summary.errors).toEqual([
      "Contacts folder f-sub was missing from Microsoft Graph's listing and a direct read " +
        'failed, so its previous contacts were kept: kept answering 400',
    ]);
  });

  it('ends the run on an auth failure of the read, writing nothing', async () => {
    const h = await backed_up_twice_ready();
    const saved = h.manifests.saved.length;
    h.script.folders = ONLY_DEFAULT;
    const denied = new AuthError('Access denied');
    h.connector.find_contact_folder = async () => {
      throw denied;
    };

    await expect(h.run()).rejects.toBe(denied);
    expect(h.manifests.saved).toHaveLength(saved);
  });

  it('reads no folder directly while the listing holds every backed-up folder', async () => {
    const h = await backed_up_twice_ready();

    await h.run();

    expect(h.found_folders).toEqual([]);
  });
});
