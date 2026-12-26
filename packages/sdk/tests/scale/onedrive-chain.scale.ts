import 'reflect-metadata';
import { describe } from 'vitest';
import {
  ONEDRIVE_CATALOG_USE_CASE_TOKEN,
  ONEDRIVE_CONNECTOR_TOKEN,
  ONEDRIVE_MANIFEST_REPOSITORY_TOKEN,
  ONEDRIVE_RESTORE_USE_CASE_TOKEN,
  ONEDRIVE_SAVE_USE_CASE_TOKEN,
  type OneDriveCatalogUseCase,
  type OneDriveManifestEntry,
  type OneDriveManifestRepository,
  type OneDriveRestoreUseCase,
  type OneDriveSaveUseCase,
} from '@wisecom/atlas-types';
import { stub_drive_restore_connector } from '@wisecom/atlas-types/testing/drive/stub-drive-restore-connector';
import { bind_onedrive } from '@wisecom/atlas-onedrive';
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
const OWNER = 'bbbbbbbb-0000-4000-8000-000000000002';

function snapshot_id(manifest: number): string {
  return `onedrive-snap-${taken_at(manifest).getTime()}-aa`;
}

/** An entry of the size a backup records. */
function file(item: number, manifest: number): OneDriveManifestEntry {
  const person = {
    id: `00000000-0000-4000-8000-${String(item % 500).padStart(12, '0')}`,
    display_name: `Person ${item % 500}`,
    email: `person.${item % 500}@example.com`,
  };
  return {
    file_id: graph_id(`file-${item}`, 34),
    drive_id: 'drive-1',
    file_name: `Quarterly report ${item}.docx`,
    parent_path: `/Projects/Client ${item % 900}`,
    size_bytes: 100,
    storage_key: `onedrive/data/${OWNER}/${graph_id(`content-${item}-${manifest}`, 64)}`,
    checksum: CONTENT_CHECKSUM,
    etag: graph_id(`etag-${item}-${manifest}`, 42),
    last_modified_at: taken_at(manifest).toISOString(),
    created_by: person,
    last_modified_by: person,
    backup_at: taken_at(manifest).toISOString(),
    change_type: is_deleted_in(manifest, item) ? 'deleted' : 'updated',
  };
}

function onedrive_chain(): ChainOperations {
  const ctx = bucket_with_content();
  const container = workload_container(ctx, bind_onedrive);
  const target = stub_drive_restore_connector([{ drive_id: 'drive-1', drive_name: 'OneDrive' }]);
  container.rebind(ONEDRIVE_CONNECTOR_TOKEN).toConstantValue(target.connector);
  const manifests = container.get<OneDriveManifestRepository>(ONEDRIVE_MANIFEST_REPOSITORY_TOKEN);
  const catalog = container.get<OneDriveCatalogUseCase>(ONEDRIVE_CATALOG_USE_CASE_TOKEN);
  const save = container.get<OneDriveSaveUseCase>(ONEDRIVE_SAVE_USE_CASE_TOKEN);
  const restore = container.get<OneDriveRestoreUseCase>(ONEDRIVE_RESTORE_USE_CASE_TOKEN);
  const newest = snapshot_id(MANIFESTS - 1);
  return {
    store: (manifest) =>
      manifests.save(ctx, {
        id: `manifest-${manifest}`,
        tenant_id: TENANT,
        owner_id: OWNER,
        snapshot_id: snapshot_id(manifest),
        created_at: taken_at(manifest),
        total_files: ENTRIES_PER_MANIFEST,
        total_size_bytes: 1,
        entries: items_of(manifest).map((item) => file(item, manifest)),
      }),
    list: (page_size) => catalog.list_onedrive_snapshot_items(TENANT, OWNER, newest, page_size),
    save: async () => {
      const options = { snapshot_id: newest, output: discarding_stream() };
      const { files_saved, errors } = await save.save_snapshot(TENANT, OWNER, options);
      return { items: files_saved, errors };
    },
    restore: async () => {
      const options = { snapshot_id: newest };
      const { files_restored, errors } = await restore.restore_onedrive(TENANT, OWNER, options);
      return { items: files_restored, errors };
    },
    written: () => target.calls.filter((call) => call.method === 'upload_small_file').length,
  };
}

describe('a OneDrive chain of 500,000 entries in a fixed heap', () => {
  test_chain_operations(onedrive_chain());
});
