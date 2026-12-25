import 'reflect-metadata';

import type { Client } from '@microsoft/microsoft-graph-client';
import { describe, expect, it } from 'vitest';
import { ListingIncompleteError } from '@wisecom/atlas-types';
import { memory_manifests } from '@wisecom/atlas-types/testing/contacts/stub-contacts-ports';
import {
  CONTACTS_MAILBOX,
  CONTACTS_SNAPSHOT,
  contacts_snapshot,
  contacts_target,
  stored_contact,
} from '@wisecom/atlas-types/testing/contacts/stub-contacts-snapshots';
import {
  graph_error,
  stub_graph_client,
  type GraphRoute,
} from '@wisecom/atlas-types/testing/graph-traffic/stub-graph-client';
import { stub_owner_leases } from '@wisecom/atlas-types/testing/stub-owner-leases';
import { tenant_factory_for } from '@wisecom/atlas-types/testing/tenant-context/stub-tenant-context-factory';
import { stub_tenant_context } from '@wisecom/atlas-types/testing/tenant-context/stub-tenant-context';

import { list_folder_contacts } from '@/adapters/graph-contacts-items';
import { ContactsRestoreService } from '@/services/restore/restore.service';

const ids = (count: number) => Array.from({ length: count }, (_, i) => ({ id: `c${i}` }));
const is_class_count = (url: string): boolean => decodeURIComponent(url).includes('0x001A');

function list_through(route: GraphRoute) {
  const graph = stub_graph_client(route);
  const client = graph.client as unknown as Client;
  return {
    calls: graph.calls,
    listing: () => list_folder_contacts(client, CONTACTS_MAILBOX, 'f-default'),
  };
}

// Issue #1142: restore creates every contact this listing does not hold, so a short one duplicates.
describe('the listing of a target contact folder', () => {
  it('asks for the count and accepts a listing that reaches it in one request', async () => {
    const { calls, listing } = list_through(() => ({ value: ids(2), '@odata.count': 2 }));

    await expect(listing()).resolves.toHaveLength(2);

    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toContain('$count=true');
  });

  it('refuses a listing that ends before the count', async () => {
    const { listing } = list_through((call) =>
      is_class_count(call.url)
        ? { value: ids(1), '@odata.count': 150 }
        : { value: ids(100), '@odata.count': 150 },
    );

    const failure = await listing().catch((err: unknown) => err);

    expect(failure).toBeInstanceOf(ListingIncompleteError);
    expect(failure).toMatchObject({ listed_count: 100, reported_count: 150 });
  });

  it('accepts a listing short only by items that are not contacts', async () => {
    const { calls, listing } = list_through((call) =>
      is_class_count(call.url)
        ? { value: ids(1), '@odata.count': 2 }
        : { value: ids(2), '@odata.count': 3 },
    );

    await expect(listing()).resolves.toHaveLength(2);

    expect(decodeURIComponent(calls[1]?.url ?? '')).toContain(
      "ep/id eq 'String 0x001A' and startswith(ep/value,'IPM.Contact')",
    );
  });

  it('fails when the count of contacts cannot be read', async () => {
    const { listing } = list_through((call) => {
      if (is_class_count(call.url)) throw graph_error(400, 'ErrorInvalidRequest');
      return { value: ids(2), '@odata.count': 3 };
    });

    await expect(listing()).rejects.toThrow('ErrorInvalidRequest');
  });

  it('stops a restore before it creates anything in that folder', async () => {
    const objects: Record<string, Buffer> = {};
    const { ctx } = stub_tenant_context(objects);
    const manifests = memory_manifests();
    const entry = stored_contact(objects, 'x1', 'src-default', { id: 'x1', displayName: 'One' });
    await manifests.save(ctx, contacts_snapshot([entry]));
    const target = contacts_target();
    const { listing } = list_through(() => ({ value: ids(100), '@odata.count': 150 }));
    target.connector.list_folder_contacts = listing;
    const service = new ContactsRestoreService(
      tenant_factory_for(ctx),
      target.connector,
      manifests,
      stub_owner_leases().leases,
    );

    const result = await service.restore_contacts('tenant-1', CONTACTS_MAILBOX, {
      snapshot_id: CONTACTS_SNAPSHOT,
    });

    expect(target.created).toEqual([]);
    expect(result.contacts_restored).toBe(0);
    expect(result.errors).toEqual([
      expect.stringContaining('listed 100 of 150 contacts in the target folder'),
    ]);
  });
});
