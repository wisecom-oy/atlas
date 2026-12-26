import 'reflect-metadata';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { with_graph_retry } from '@wisecom/atlas-m365-graph';
import { AuthError, GraphUnavailableError } from '@wisecom/atlas-types';
import {
  ATTEMPTS_PER_RETRY_CHAIN,
  GraphOutageFault,
  RETRY_BUDGET_SPAN_MS,
} from '@wisecom/atlas-types/testing/graph-traffic/graph-outage-fault';
import {
  contact,
  fake_connector,
  memory_cursors,
  memory_manifests,
} from '@wisecom/atlas-types/testing/contacts/stub-contacts-ports';
import { graph_error } from '@wisecom/atlas-types/testing/graph-traffic/stub-graph-client';
import { stub_owner_leases } from '@wisecom/atlas-types/testing/stub-owner-leases';
import { tenant_factory_for } from '@wisecom/atlas-types/testing/tenant-context/stub-tenant-context-factory';
import { stub_tenant_context } from '@wisecom/atlas-types/testing/tenant-context/stub-tenant-context';

import { CONTACTS_READ, graph_call } from '@/adapters/graph-contacts-requests';
import { ContactsBackupService } from '@/services/backup/backup.service';

const MAILBOX = '00000000-0000-0000-0000-00000000abcd';

/** Two folders; the photo request of `c-bad`, in the first, answers through `serve_bad`. */
function harness(serve_bad: () => Promise<never>) {
  const { connector, script } = fake_connector();
  const manifests = memory_manifests();
  const cursors = memory_cursors();
  const delta = (ids: string[], delta_link: string) => ({
    upserted: ids.map((id) => contact(id)),
    removed_ids: [],
    delta_link,
    reset: false,
  });
  script.deltas = {
    'f-default': delta(['c-1', 'c-bad', 'c-2'], 'default-1'),
    'f-sub': delta(['c-3'], 'sub-1'),
  };
  connector.fetch_contact_photo = async (_mailbox, _folder, contact_id) =>
    contact_id === 'c-bad' ? serve_bad() : undefined;
  const service = new ContactsBackupService(
    tenant_factory_for(stub_tenant_context().ctx),
    connector,
    manifests,
    cursors,
    stub_owner_leases().leases,
  );
  /** Runs one backup while simulated time covers a retry budget. */
  const run = async (): Promise<unknown> => {
    const outcome = service.backup_contacts('tenant-1', MAILBOX).catch((err: unknown) => err);
    await vi.advanceTimersByTimeAsync(RETRY_BUDGET_SPAN_MS);
    return outcome;
  };
  return { connector, manifests, cursors, run };
}

const refuse = (): Promise<never> =>
  graph_call(CONTACTS_READ, () => Promise.reject(graph_error(403, 'ErrorAccessDenied', 'No')));

// Issue #1161: one contact that always failed kept every other contact out of the backup.
describe('a contacts backup with one contact Graph never serves', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it.each([
    ['always answers 503', () => with_graph_retry(new GraphOutageFault().send)],
    ['is refused with a missing-grant code', refuse],
  ])('names a contact that %s, stores the rest, and keeps no link past it', async (_, serve) => {
    const h = harness(serve);
    h.connector.probe_availability = async () => undefined;

    const outcome = await h.run();

    expect(outcome).toMatchObject({
      summary: { errors: [expect.stringContaining('c-bad')], healthy: false },
    });
    const ids = h.manifests.saved
      .at(-1)
      ?.entries.map((entry) => entry.contact_id)
      .sort();
    expect(ids).toEqual(['c-1', 'c-2', 'c-3']);
    expect(h.cursors.saved.at(-1)?.delta_link_by_folder).toEqual({ 'f-sub': 'sub-1' });
  });

  it('still ends the run on a missing grant when the folders themselves are refused', async () => {
    const h = harness(refuse);
    h.connector.probe_availability = refuse;

    await expect(h.run()).resolves.toBeInstanceOf(AuthError);
    expect(h.manifests.saved).toEqual([]);
  });

  it('still ends the run as an outage when the mailbox does not answer either', async () => {
    const graph = new GraphOutageFault();
    const h = harness(() => with_graph_retry(graph.send));
    h.connector.probe_availability = () => with_graph_retry(graph.send);

    await expect(h.run()).resolves.toBeInstanceOf(GraphUnavailableError);
    expect(graph.requests).toBe(ATTEMPTS_PER_RETRY_CHAIN + 1);
  });
});
