/**
 * Issue #1011: a selected-contact restore keeps the safety properties of a full restore.
 * Cancellation, permission refusal and listing failures behave as they do for the whole snapshot.
 */
import { stub_owner_leases } from '@wisecom/atlas-types/testing/stub-owner-leases';
import 'reflect-metadata';

import { describe, expect, it } from 'vitest';
import {
  AuthError,
  GraphUnavailableError,
  MissingGraphPermissionsError,
} from '@wisecom/atlas-types';
import type { ContactsRestoreOptions } from '@wisecom/atlas-types';
import {
  contact,
  memory_manifests,
} from '@wisecom/atlas-types/testing/contacts/stub-contacts-ports';
import { tenant_factory_for } from '@wisecom/atlas-types/testing/tenant-context/stub-tenant-context-factory';
import {
  CONTACTS_MAILBOX,
  CONTACTS_SNAPSHOT,
  contacts_snapshot,
  contacts_target,
  type ContactsTarget,
  stored_contact,
} from '@wisecom/atlas-types/testing/contacts/stub-contacts-snapshots';
import { stub_tenant_context } from '@wisecom/atlas-types/testing/tenant-context/stub-tenant-context';

import { ContactsRestoreService } from '@/services/restore/restore.service';

/** Restores `contact_ids` from a snapshot of three default-folder contacts and one in `Sub`. */
async function restore_into(
  target: ContactsTarget,
  contact_ids: string[],
  options: Partial<ContactsRestoreOptions> = {},
) {
  const objects: Record<string, Buffer> = {};
  const entries = [
    stored_contact(objects, 'c1', 'src-default', contact('c1')),
    stored_contact(objects, 'c2', 'src-default', contact('c2')),
    stored_contact(objects, 'c3', 'src-default', contact('c3')),
    stored_contact(objects, 's1', 'src-sub', contact('s1')),
  ];
  const { ctx } = stub_tenant_context(objects);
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
    contact_ids,
    ...options,
  });
}

function missing_grant(permission: string): MissingGraphPermissionsError {
  return new MissingGraphPermissionsError('403', {
    permissions: [permission],
    status_code: 403,
    graph_code: 'ErrorAccessDenied',
  });
}

/** Makes every listing of the default folder fail with `failure`, counting the listings. */
function fail_default_listing(target: ContactsTarget, failure: () => Error): string[] {
  const listed: string[] = [];
  const list = target.connector.list_folder_contacts.bind(target.connector);
  target.connector.list_folder_contacts = async (mailbox, folder_id) => {
    listed.push(folder_id);
    if (folder_id === 'f-default') throw failure();
    return list(mailbox, folder_id);
  };
  return listed;
}

describe('selected-contact restore safety (issue #1011)', () => {
  it('restores nothing when the run is interrupted before it starts', async () => {
    const target = contacts_target();

    const result = await restore_into(target, ['c1'], { should_interrupt: () => true });

    expect(result.interrupted).toBe(true);
    expect(result.contacts_restored).toBe(0);
    expect(target.created).toEqual([]);
  });

  it('stops before the next selected contact once the caller aborts', async () => {
    const target = contacts_target();
    const controller = new AbortController();
    const create = target.connector.create_contact.bind(target.connector);
    target.connector.create_contact = async (...args) => {
      const id = await create(...args);
      controller.abort();
      return id;
    };

    const result = await restore_into(target, ['c1', 'c3'], { abort_signal: controller.signal });

    expect(result.interrupted).toBe(true);
    expect(result.contacts_restored).toBe(1);
    expect(target.created).toHaveLength(1);
  });

  it('ends the run on an AuthError, as a full restore does', async () => {
    const target = contacts_target();
    const listed = fail_default_listing(
      target,
      () => new AuthError('Contacts.ReadWrite is not granted'),
    );

    await expect(restore_into(target, ['c1', 'c2'])).rejects.toBeInstanceOf(AuthError);
    expect(listed).toEqual(['f-default']);
    expect(target.created).toEqual([]);
  });

  it('fails the selected contacts of a folder whose listing failed, never treating it as empty', async () => {
    const target = contacts_target();
    const listed = fail_default_listing(
      target,
      () =>
        new GraphUnavailableError(
          'Microsoft Graph kept failing after 12 retries: 503 ServiceUnavailable',
          { retries: 12, elapsed_ms: 1_411_000 },
          { status_code: 503 },
        ),
    );

    const result = await restore_into(target, ['c1', 'c3', 's1']);

    expect(listed.filter((id) => id === 'f-default')).toHaveLength(1);
    expect(result.errors).toHaveLength(2);
    expect(result.contacts_skipped).toBe(0);
    expect(result.contacts_restored).toBe(1);
    expect(target.created.map((c) => c.folder_id)).toEqual(['f-new-1']);
  });

  it('names a contact refused as a missing grant and restores the next (issue #1161)', async () => {
    const target = contacts_target();
    const create = target.connector.create_contact.bind(target.connector);
    let sent = 0;
    target.connector.create_contact = async (...args) => {
      sent++;
      if (sent === 1) throw missing_grant('Contacts.ReadWrite');
      return create(...args);
    };

    const result = await restore_into(target, ['c1', 'c2', 'c3']);

    expect(result.contacts_restored).toBe(2);
    expect(result.errors).toEqual([
      expect.stringContaining('Microsoft Graph refused this write with 403 ErrorAccessDenied'),
    ]);
  });
});
