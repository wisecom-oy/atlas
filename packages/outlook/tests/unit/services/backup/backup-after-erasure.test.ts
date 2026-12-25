import 'reflect-metadata';
import { describe, expect, it } from 'vitest';
import type { DeltaSyncResult, MailboxConnector } from '@wisecom/atlas-types';
import { stub_owner_leases } from '@wisecom/atlas-types/testing/stub-owner-leases';
import {
  ALL_ITEMS,
  back_up_after_killed_erasures,
  back_up_with_retained_head,
} from '@wisecom/atlas-types/testing/tenant-context/erased-owner-drill';
import { versioned_tenant_bucket } from '@wisecom/atlas-types/testing/tenant-context/versioned-tenant-bucket';
import { S3MailboxDeltaCursorRepository } from '@/adapters/s3-mailbox-delta-cursor-repository.adapter';
import { S3OutlookManifestRepository } from '@/adapters/s3-outlook-manifest-repository.adapter';
import { MailboxSyncService } from '@/services/backup/mailbox-sync.service';
import { DeletionService } from '@/services/deletion/deletion.service';
import { load_snapshot_chain } from '@/services/shared/manifest-chain';
import { merge_snapshot_entries } from '@/services/shared/manifest-entry-merger';
import { MailboxStatusService } from '@/services/status/mailbox-status.service';
import { make_message } from './mailbox-sync.fixtures';

/**
 * Issue #1154: Object Lock kept the head manifest through a mailbox deletion, and the next backup
 * resumed from it. Every message only the erased manifests recorded was in no snapshot.
 */
const TENANT = 'tenant-test';
const OWNER = '00000000-0000-0000-0000-00000000abcd';

/** A mailbox of one folder whose delta lists the messages added after the link it is given. */
function mailbox_graph() {
  const messages: string[] = [];
  const links: (string | undefined)[] = [];
  const connector = {
    mailbox_exists: async () => true,
    list_mail_folders: async () => [
      { folder_id: 'f1', display_name: 'Inbox', folder_path: 'Inbox', total_item_count: 1 },
    ],
    fetch_delta: async (
      _mailbox: unknown,
      _folder: string,
      link?: string,
    ): Promise<DeltaSyncResult> => {
      links.push(link);
      const since = link === undefined ? 0 : Number(link.split(':')[1]);
      return {
        messages: messages.slice(since).map((id) => make_message(id, `body of ${id}`)),
        removed_ids: [],
        delta_link: `link:${messages.length}`,
        delta_reset: false,
      };
    },
    fetch_attachments: async () => [],
  } as unknown as MailboxConnector;
  return { messages, links, connector };
}

function rig() {
  const bucket = versioned_tenant_bucket(TENANT);
  const graph = mailbox_graph();
  const manifests = new S3OutlookManifestRepository();
  const leases = stub_owner_leases().leases;
  const cursors = new S3MailboxDeltaCursorRepository();
  const backups = new MailboxSyncService(
    bucket.factory,
    graph.connector,
    manifests,
    cursors,
    leases,
  );
  const deletion = new DeletionService(bucket.factory, manifests, leases);
  /** The messages a restore of the newest snapshot can write: listed in its chain and stored. */
  const restorable = async (): Promise<string[]> => {
    const { manifest } = await manifests.find_latest_readable(bucket.ctx, OWNER);
    if (manifest === undefined) return [];
    const chain = await load_snapshot_chain(manifests, bucket.ctx, manifest.snapshot_id);
    const found: string[] = [];
    for (const entry of merge_snapshot_entries(chain)) {
      if (await bucket.storage.exists(entry.storage_key)) found.push(entry.object_id);
    }
    return found.sort();
  };
  const status = new MailboxStatusService(bucket.factory, graph.connector, manifests, cursors);
  return {
    bucket,
    links: graph.links,
    manifests,
    add_item: (id: string) => void graph.messages.push(id),
    back_up: async (force_full = false) =>
      (await backups.sync_mailbox(TENANT, OWNER, { force_full })).snapshot.id,
    erase: () => deletion.delete_mailbox_data(TENANT, OWNER),
    delete_snapshot: (id: string) => deletion.delete_snapshot(TENANT, id),
    status: () => status.check_mailbox_status(TENANT, OWNER),
    restorable,
  };
}

describe('an Outlook backup after a mailbox deletion that kept the head manifest', () => {
  it('reads every folder in full, and its snapshot restores every message', async () => {
    const h = rig();
    await back_up_with_retained_head(h);
    expect(await h.erase()).toMatchObject({ retained_manifests: 1, deleted_manifests: 1 });

    await h.back_up();

    expect(h.links.at(-1)).toBeUndefined();
    expect(await h.restorable()).toEqual(ALL_ITEMS);
  });

  it('resumes again on the run after the full one', async () => {
    const h = rig();
    await back_up_with_retained_head(h);
    await h.erase();
    await h.back_up();

    await h.back_up();

    expect(h.links.at(-1)).toBe('link:4');
  });

  it('reads in full again when the snapshot written after the deletion is deleted', async () => {
    const h = rig();
    await back_up_with_retained_head(h);
    await h.erase();
    await h.delete_snapshot(await h.back_up());

    await h.back_up();

    expect(h.links.at(-1)).toBeUndefined();
    expect(await h.restorable()).toEqual(ALL_ITEMS);
  });

  it('restores every message after a deletion killed at any write', async () => {
    const runs = await back_up_after_killed_erasures(rig);

    expect(runs.length).toBeGreaterThan(3);
    expect(runs.filter((run) => run.restorable.join() !== ALL_ITEMS.join())).toEqual([]);
  });

  it('still resumes a mailbox last backed up before #370 from its manifest', async () => {
    const h = rig();
    const head = await back_up_with_retained_head(h);
    await h.bucket.storage.delete(`_meta/outlook-cursors/${OWNER}.json`);

    await h.back_up();

    expect(h.links.at(-1)).toBe('link:4');
    const { manifest } = await h.manifests.find_latest_readable(h.bucket.ctx, OWNER);
    expect(manifest?.snapshot_id).toBe(head);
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
