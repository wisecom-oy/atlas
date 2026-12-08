import { describe, expect, it, vi } from 'vitest';
import { AuthError, StorageFullError } from '@wisecom/atlas-types';
import type { MailboxConnector, MessageExtendedProperties } from '@wisecom/atlas-types';
import { stub_tenant_context } from '@wisecom/atlas-types/testing/tenant-context/stub-tenant-context';
import { sync_single_folder } from '@/services/backup/folder-sync-executor';
import {
  deferred,
  folder_sync_params,
  mime_of,
  page_message,
  settle_pending_work,
  streamed_round,
} from './concurrent-capture.fixtures';

/**
 * Issue #796. The reactions and pins of a page were read before its first message was captured,
 * so the mailbox did nothing else for the length of that batch, once per page. A manifest entry
 * needs them only when its message is stored, so the read now runs beside the captures.
 */

const PAGE = [page_message('msg-1'), page_message('msg-2')];
const REACTIONS = [
  { id: 'String {41F28F13-83F4-4114-A584-EEDB5A6B0BFF} Name OwnerReactionType', value: 'like' },
];

type Properties = Map<string, MessageExtendedProperties>;

/** A connector that streams `PAGE`, with a property read the test settles by hand. */
function connector_with_held_property_read(fetch_mime: MailboxConnector['fetch_mime']): {
  readonly connector: Partial<MailboxConnector>;
  readonly property_read: ReturnType<typeof deferred<Properties>>;
} {
  const property_read = deferred<Properties>();
  const connector: Partial<MailboxConnector> = {
    fetch_extended_properties: () => property_read.promise,
    fetch_delta: async (_tenant, _owner, _folder, _link, on_page) => {
      await on_page?.(1, PAGE.length, PAGE);
      return streamed_round();
    },
    ...(fetch_mime ? { fetch_mime } : {}),
  };
  return { connector, property_read };
}

describe('reading a page reactions and pins beside its message captures', () => {
  it('stores the messages while the property read is still in flight', async () => {
    const { ctx, objects } = stub_tenant_context();
    const { connector, property_read } = connector_with_held_property_read(
      async (_tenant, _owner, message_id) => mime_of(message_id),
    );
    let finished = false;
    const syncing = sync_single_folder(folder_sync_params(ctx, connector)).finally(
      () => (finished = true),
    );
    await settle_pending_work();

    expect(Object.keys(objects)).toHaveLength(2);
    // The entries wait for the read: reactions and pin are recorded on them.
    expect(finished).toBe(false);

    property_read.resolve(
      new Map([
        ['msg-1', { reaction_properties: REACTIONS, pin_properties: [] }],
        ['msg-2', { reaction_properties: [], pin_properties: [] }],
      ]),
    );
    const result = await syncing;
    expect(result.entries[0]!.reaction_properties).toEqual(REACTIONS);
    expect(result.entries[1]).not.toHaveProperty('reaction_properties');
    expect(result.reactions_not_captured).toBe(0);
    expect(result.complete).toBe(true);
  });

  it('fails the folder on lost access to the properties only once the captures have settled', async () => {
    const { ctx } = stub_tenant_context();
    const mime_read = deferred<Buffer>();
    const { connector, property_read } = connector_with_held_property_read(() => mime_read.promise);
    const denied = new AuthError('403 from Graph');
    let settled = false;
    const outcome = sync_single_folder(folder_sync_params(ctx, connector))
      .catch((err: unknown) => err)
      .finally(() => (settled = true));
    await settle_pending_work();

    property_read.reject(denied);
    await settle_pending_work();
    expect(settled).toBe(false);

    mime_read.resolve(mime_of('msg-1'));
    expect(await outcome).toBe(denied);
  });

  it('reports a full storage from the captures over a failed property read', async () => {
    const { ctx } = stub_tenant_context();
    const full = new StorageFullError();
    ctx.storage.put = vi.fn().mockRejectedValue(full);
    const { connector, property_read } = connector_with_held_property_read(
      async (_tenant, _owner, message_id) => mime_of(message_id),
    );
    const outcome = sync_single_folder(folder_sync_params(ctx, connector)).catch(
      (err: unknown) => err,
    );
    await settle_pending_work();

    property_read.reject(new AuthError('403 from Graph'));

    expect(await outcome).toBe(full);
  });
});
