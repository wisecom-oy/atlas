import 'reflect-metadata';
import { describe, expect, it } from 'vitest';
import { read_only_storage } from '@wisecom/atlas-types/testing/object-storage/read-only-storage';
import {
  content_keys_under,
  run_content_sweep,
} from '@wisecom/atlas-types/testing/retention/content-sweep-outcome';
import { tenant_factory_for } from '@wisecom/atlas-types/testing/tenant-context/stub-tenant-context-factory';
import { calendar_prune_target } from '@/services/retention/prune-target';
import { CalendarReferencedContentService } from '@/services/retention/referenced-content.service';
import { MAILBOX, attachment, event, prune_rig } from './prune-fixtures';

/** Issue #1150: the events and attachments a mailbox's snapshots reference, read only. */

async function rig() {
  const mailbox = await prune_rig();
  const { ctx, manifests } = mailbox;
  const target = calendar_prune_target(ctx, manifests, MAILBOX);
  const orphan_file = await attachment(ctx, 'orphan', 'orphan bytes');
  const orphan_event = await event(ctx, 'orphan', 'v1', [orphan_file]);
  const view = read_only_storage(ctx.storage);
  const find = async () =>
    new CalendarReferencedContentService(
      tenant_factory_for({ ...ctx, storage: view.storage }),
      manifests,
    ).find_referenced_content('tenant-1', MAILBOX, {
      candidates: await content_keys_under(ctx.storage, target.content_prefixes),
    });
  const [manifest_key] = await ctx.storage.list(target.manifest_prefix);
  const orphans = [orphan_file.storage_key, orphan_event.storage_key];
  return { ...mailbox, target, view, find, orphans, manifest_key: manifest_key ?? '' };
}

describe('CalendarReferencedContentService', () => {
  it('answers as the sweep decides, from a store that refuses every write', async () => {
    const { ctx, service, target, find, view, orphans, ...stored } = await rig();

    const answer = await find();
    const sweep = await run_content_sweep(ctx.storage, target.content_prefixes, (options) =>
      service.prune_snapshots('tenant-1', MAILBOX, options),
    );

    const referenced = [stored.agenda, stored.minutes, stored.old_meeting, stored.meeting];
    expect([...sweep.deleted].sort()).toEqual([...orphans].sort());
    expect([...sweep.kept].sort()).toEqual(referenced.map((ref) => ref.storage_key).sort());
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
