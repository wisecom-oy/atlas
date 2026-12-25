import 'reflect-metadata';
import { describe } from 'vitest';
import {
  CATALOG_USE_CASE_TOKEN,
  MAILBOX_CONNECTOR_TOKEN,
  MANIFEST_REPOSITORY_TOKEN,
  RESTORE_CONNECTOR_TOKEN,
  RESTORE_USE_CASE_TOKEN,
  SAVE_USE_CASE_TOKEN,
  type CatalogUseCase,
  type ManifestEntry,
  type ManifestRepository,
  type RestoreUseCase,
  type SaveUseCase,
} from '@wisecom/atlas-types';
import { bind_outlook } from '@wisecom/atlas-outlook';
import {
  test_chain_operations,
  workload_container,
  type ChainOperations,
} from './chain-operations';
import {
  bucket_with_content,
  CONTENT_CHECKSUM,
  discarding_stream,
  ENTRIES_PER_MANIFEST,
  graph_id,
  is_deleted_in,
  items_of,
  MANIFESTS,
  taken_at,
} from './generated-chain.fixtures';

const TENANT = 'tenant-1';
const OWNER = 'aaaaaaaa-0000-4000-8000-000000000001';
const FOLDER = { folder_id: 'folder-1', display_name: 'Inbox', folder_path: 'Inbox' };

function message_id(item: number): string {
  return graph_id(`message-${item}`, 152);
}

/** An entry of the size a backup records. */
function message(item: number, manifest: number): ManifestEntry {
  return {
    object_id: message_id(item),
    storage_key: `data/${OWNER}/${graph_id(`content-${item}-${manifest}`, 64)}`,
    checksum: CONTENT_CHECKSUM,
    size_bytes: 100,
    subject: `Weekly status report ${item}`,
    folder_id: FOLDER.folder_id,
    payload_format: 'mime',
    from: { name: `Person ${item % 500}`, address: `person.${item % 500}@example.com` },
    received_at: taken_at(manifest).toISOString(),
  };
}

/** A target mailbox that accepts every message, and how many it was given. */
function counting_target() {
  let created = 0;
  return {
    connector: {
      mailbox_exists: async () => true,
      list_mail_folders: async () => [],
      create_mail_folder: async () => FOLDER,
      create_message: async () => `restored-${created++}`,
    },
    created: () => created,
  };
}

function outlook_chain(): ChainOperations {
  const ctx = bucket_with_content();
  const container = workload_container(ctx, bind_outlook);
  const target = counting_target();
  container.rebind(MAILBOX_CONNECTOR_TOKEN).toConstantValue(target.connector);
  container.rebind(RESTORE_CONNECTOR_TOKEN).toConstantValue(target.connector);
  const manifests = container.get<ManifestRepository>(MANIFEST_REPOSITORY_TOKEN);
  const catalog = container.get<CatalogUseCase>(CATALOG_USE_CASE_TOKEN);
  const save = container.get<SaveUseCase>(SAVE_USE_CASE_TOKEN);
  const restore = container.get<RestoreUseCase>(RESTORE_USE_CASE_TOKEN);
  const newest = `snap-${MANIFESTS - 1}`;
  return {
    store: (manifest) => {
      const items = items_of(manifest);
      const deleted = items.filter((item) => is_deleted_in(manifest, item));
      const entries = items.filter((item) => !is_deleted_in(manifest, item));
      return manifests.save(ctx, {
        id: `manifest-${manifest}`,
        tenant_id: TENANT,
        owner_id: OWNER,
        snapshot_id: `snap-${manifest}`,
        created_at: taken_at(manifest),
        total_objects: ENTRIES_PER_MANIFEST,
        total_size_bytes: 1,
        delta_links: { [FOLDER.folder_id]: 'link' },
        folders: [{ ...FOLDER, total_item_count: 1 }],
        entries: entries.map((item) => message(item, manifest)),
        removed_object_ids: deleted.map(message_id),
      });
    },
    list: (page_size) => catalog.list_snapshot_items(TENANT, newest, page_size),
    save: async () => {
      const options = { output: discarding_stream() };
      const { saved_count, errors } = await save.save_snapshot(TENANT, newest, options);
      return { items: saved_count, errors };
    },
    restore: async () => {
      const { restored_count, errors } = await restore.restore_snapshot(TENANT, newest);
      return { items: restored_count, errors };
    },
    written: target.created,
  };
}

describe('an Outlook chain of 500,000 entries in a fixed heap', () => {
  test_chain_operations(outlook_chain());
});
