import 'reflect-metadata';
import { describe, expect, it } from 'vitest';
import { read_only_storage } from '@wisecom/atlas-types/testing/object-storage/read-only-storage';
import {
  content_keys_under,
  run_content_sweep,
} from '@wisecom/atlas-types/testing/retention/content-sweep-outcome';
import { tenant_factory_for } from '@wisecom/atlas-types/testing/tenant-context/stub-tenant-context-factory';
import { contacts_prune_target } from '@/services/retention/prune-target';
import { ContactsReferencedContentService } from '@/services/retention/referenced-content.service';
import { MAILBOX, prune_rig, stored_contact, three_snapshots } from './prune-fixtures';

/** Issue #1150: the contacts and photos a mailbox's snapshots reference, read only. */

async function rig() {
  const mailbox = prune_rig();
  const { ctx, manifests } = mailbox;
  const target = contacts_prune_target(ctx, manifests, MAILBOX);
  const { ada_1 } = await three_snapshots(mailbox);
  const orphan = await stored_contact(ctx, 'dee', 'v1', 'photo-d');
  const view = read_only_storage(ctx.storage);
  const find = async () =>
    new ContactsReferencedContentService(
      tenant_factory_for({ ...ctx, storage: view.storage }),
      manifests,
    ).find_referenced_content('tenant-1', MAILBOX, {
      candidates: await content_keys_under(ctx.storage, target.content_prefixes),
    });
  const [manifest_key] = await ctx.storage.list(target.manifest_prefix);
  return { ...mailbox, target, view, find, ada_1, orphan, manifest_key: manifest_key ?? '' };
}

describe('ContactsReferencedContentService', () => {
  it('answers as the sweep decides, from a store that refuses every write', async () => {
    const { ctx, service, target, find, view, ada_1, orphan } = await rig();

    const answer = await find();
    const sweep = await run_content_sweep(ctx.storage, target.content_prefixes, (options) =>
      service.prune_snapshots('tenant-1', MAILBOX, options),
    );

    expect([...sweep.deleted].sort()).toEqual(
      [orphan.storage_key, orphan.photo_storage_key].sort(),
    );
    expect(sweep.kept).toEqual(
      expect.arrayContaining([ada_1.storage_key, ada_1.photo_storage_key]),
    );
    expect(answer).toEqual({
      status: 'complete',
      referenced: sweep.kept,
      unreferenced: sweep.deleted,
    });
    expect(view.refused).toEqual([]);
  });

  it('has no answer while a manifest is damaged, and names it', async () => {
    const { ctx, find, manifest_key } = await rig();
    await ctx.storage.put(manifest_key, Buffer.from('damaged'));

    expect(await find()).toEqual({
      status: 'unknown',
      reason: 'unreadable_objects',
      unreadable_keys: [manifest_key],
    });
  });

  it('has no answer while a manifest is quarantined', async () => {
    const { ctx, find, manifest_key } = await rig();
    await ctx.storage.put(`_quarantine/${manifest_key}`, Buffer.from('damaged'));

    expect(await find()).toEqual({ status: 'unknown', reason: 'quarantined_objects' });
  });
});
