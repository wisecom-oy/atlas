import 'reflect-metadata';

import { describe, expect, it, vi } from 'vitest';
import { AuthError, GraphUnavailableError, type ContactFolderDelta } from '@wisecom/atlas-types';
import {
  contact,
  fake_connector,
  folder,
  memory_cursors,
  memory_manifests,
} from '@wisecom/atlas-types/testing/contacts/stub-contacts-ports';
import { tenant_factory_for } from '@wisecom/atlas-types/testing/tenant-context/stub-tenant-context-factory';
import { stub_owner_leases } from '@wisecom/atlas-types/testing/stub-owner-leases';
import { stub_tenant_context } from '@wisecom/atlas-types/testing/tenant-context/stub-tenant-context';
import { STATUS_PEEK_MAX_PAGES } from '@wisecom/atlas-core/services/shared/status-peek/status-peek-limits';

import { ContactsBackupService } from '@/services/backup/backup.service';
import { ContactsStatusService } from '@/services/status/status.service';

const MAILBOX = '00000000-0000-0000-0000-00000000abcd';

function delta(
  delta_link: string,
  upserted: string[] = [],
  removed_ids: string[] = [],
  reset = false,
): ContactFolderDelta {
  return { upserted: upserted.map((id) => contact(id)), removed_ids, delta_link, reset };
}

/** Status and backup services over the same in-memory stores. */
function harness() {
  const { connector, script, delta_calls } = fake_connector();
  const manifests = memory_manifests();
  const cursors = memory_cursors();
  const { ctx, objects } = stub_tenant_context();
  const factory = tenant_factory_for(ctx);
  const status_service = new ContactsStatusService(
    { ...factory, create: () => Promise.reject(new Error('status opened storage for writing')) },
    connector,
    manifests,
    cursors,
  );
  const backup_service = new ContactsBackupService(
    factory,
    connector,
    manifests,
    cursors,
    stub_owner_leases().leases,
  );
  return {
    connector,
    script,
    delta_calls,
    manifests,
    cursors,
    objects,
    status: () => status_service.check_contacts_status('tenant-1', MAILBOX),
    backup: () => backup_service.backup_contacts('tenant-1', MAILBOX),
  };
}

/** A backed-up mailbox: one contact per folder, links `link-default-1` and `link-sub-1`. */
async function backed_up() {
  const h = harness();
  h.script.deltas = {
    'f-default': delta('link-default-1', ['c1']),
    'f-sub': delta('link-sub-1', ['c2']),
  };
  await h.backup();
  h.delta_calls.length = 0;
  return h;
}

describe('ContactsStatusService', () => {
  it('counts each folder from the link the next backup resumes, labelled by its path', async () => {
    const h = await backed_up();
    h.script.deltas = {
      'f-default': delta('link-default-2', ['c3', 'c1'], ['c9']),
      'f-sub': delta('link-sub-2'),
    };

    const result = await h.status();

    const limit = { max_pages: STATUS_PEEK_MAX_PAGES };
    expect(h.delta_calls).toEqual([
      { folder_id: 'f-default', delta_link: 'link-default-1', limit },
      { folder_id: 'f-sub', delta_link: 'link-sub-1', limit },
    ]);
    expect(result.folders).toEqual([
      {
        folder_id: 'f-default',
        folder_name: 'Contacts',
        has_backup: true,
        pending_new: 2,
        pending_removed: 1,
        pending_capped: false,
        checkpoint_expired: false,
        is_up_to_date: false,
      },
      {
        folder_id: 'f-sub',
        folder_name: 'Sub',
        has_backup: true,
        pending_new: 0,
        pending_removed: 0,
        pending_capped: false,
        checkpoint_expired: false,
        is_up_to_date: true,
      },
    ]);
    expect(result).toMatchObject({
      owner_id: MAILBOX,
      last_snapshot_id: h.manifests.saved[0]?.snapshot_id,
      total_folders: 2,
      total_pending_changes: 3,
      pending_capped: false,
      is_up_to_date: false,
    });
  });

  it('writes no cursor, manifest or storage object, so the next backup reads the changes the peek counted', async () => {
    const h = await backed_up();
    h.script.deltas = {
      'f-default': delta('link-default-2', ['c3']),
      'f-sub': delta('link-sub-2', [], ['c2']),
    };
    const objects_before = { ...h.objects };
    const cursor_save = vi.spyOn(h.cursors, 'save');
    const manifest_save = vi.spyOn(h.manifests, 'save');

    const status = await h.status();
    const status_reads = h.delta_calls
      .splice(0)
      .map(({ folder_id, delta_link }) => ({ folder_id, delta_link }));

    expect(cursor_save).not.toHaveBeenCalled();
    expect(manifest_save).not.toHaveBeenCalled();
    expect(h.objects).toEqual(objects_before);

    // Same links, read without the peek's page limit. Each delta item here is a distinct change
    // the backup stores, so the totals agree; in general the peek counts delta items, which can
    // exceed what the backup changes (a contact created and deleted since the last run).
    const run = await h.backup();
    expect(h.delta_calls).toEqual(status_reads);
    expect(status.total_pending_changes).toBe(2);
    expect(run.summary.contacts_changed + run.summary.contacts_removed).toBe(2);
  });

  it('reports every folder as never backed up, reading no delta, for a mailbox never backed up', async () => {
    const h = harness();

    const result = await h.status();

    expect(h.delta_calls).toEqual([]);
    expect(result.last_backup_at).toBeUndefined();
    expect(result.folders.map((f) => [f.folder_id, f.has_backup])).toEqual([
      ['f-default', false],
      ['f-sub', false],
    ]);
    expect(result.is_up_to_date).toBe(false);
  });

  it('reports a folder created since the last backup as never backed up', async () => {
    const h = await backed_up();
    h.script.folders = [...h.script.folders, folder('f-new', 'New', ['New'])];
    h.script.deltas = {
      'f-default': delta('link-default-2'),
      'f-sub': delta('link-sub-2'),
    };

    const result = await h.status();

    expect(result.folders.at(-1)).toMatchObject({ folder_id: 'f-new', has_backup: false });
    expect(h.delta_calls.map((c) => c.folder_id)).toEqual(['f-default', 'f-sub']);
  });

  it('counts the full re-read and flags the expired checkpoint when Graph rejected the stored link', async () => {
    const h = await backed_up();
    h.script.deltas = {
      'f-default': delta('link-default-fresh', ['c1', 'c4'], [], true),
      'f-sub': delta('link-sub-2'),
    };

    const result = await h.status();

    expect(result.folders[0]).toMatchObject({
      has_backup: true,
      pending_new: 2,
      checkpoint_expired: true,
      is_up_to_date: false,
    });
    expect(result.folders[1]?.checkpoint_expired).toBe(false);
    expect(h.cursors.saved.at(-1)?.delta_link_by_folder['f-default']).toBe('link-default-1');
  });

  it('reports a folder whose read stopped at the page cap as a lower bound', async () => {
    const h = await backed_up();
    h.script.deltas = {
      'f-default': { ...delta('', ['c3', 'c4'], ['c1']), capped: true },
      'f-sub': delta('link-sub-2'),
    };

    const result = await h.status();

    expect(result.folders[0]).toMatchObject({ pending_new: 2, pending_capped: true });
    expect(result.folders[1]?.pending_capped).toBe(false);
    expect(result).toMatchObject({ total_pending_changes: 3, pending_capped: true });
  });

  it('records a folder whose peek failed and still checks the others', async () => {
    const h = await backed_up();
    h.script.deltas = { 'f-default': delta('link-default-2') };

    const result = await h.status();

    expect(result.folders[0]?.is_up_to_date).toBe(true);
    expect(result.folders[1]).toMatchObject({ is_up_to_date: false });
    expect(result.folders[1]?.peek_error).toMatch(/^Error: /);
  });

  it('rejects with AuthError when Graph refuses the peek', async () => {
    const h = await backed_up();
    const refused = new AuthError('Graph returned 403');
    vi.spyOn(h.connector, 'fetch_contact_delta').mockRejectedValue(refused);

    await expect(h.status()).rejects.toBe(refused);
  });

  it('names Graph unavailable on the row, so the CLI can exit 3', async () => {
    const h = await backed_up();
    h.script.deltas = { 'f-sub': delta('link-sub-2') };
    vi.spyOn(h.connector, 'fetch_contact_delta').mockRejectedValueOnce(
      new GraphUnavailableError('Graph kept answering 503', { retries: 12, elapsed_ms: 60_000 }),
    );

    const result = await h.status();

    expect(result.folders[0]?.peek_error).toBe('GraphUnavailableError: Graph kept answering 503');
    expect(result.folders[1]?.is_up_to_date).toBe(true);
  });
});
