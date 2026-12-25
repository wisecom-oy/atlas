import type { ChainReadOptions } from '@wisecom/atlas-types';
import { PassThrough } from 'node:stream';
import { vi } from 'vitest';
import type { ChainRig } from '@wisecom/atlas-types/testing/snapshot-chain/chain-rig';
import { stub_graph_drive } from '@wisecom/atlas-types/testing/drive/stub-drive-backup-rig';
import { stub_drive_restore_connector } from '@wisecom/atlas-types/testing/drive/stub-drive-restore-connector';
import { stub_owner_leases } from '@wisecom/atlas-types/testing/stub-owner-leases';
import { versioned_tenant_bucket } from '@wisecom/atlas-types/testing/tenant-context/versioned-tenant-bucket';
import { read_zip_entries } from '@wisecom/atlas-types/testing/zip-entry-reader';
import { S3SharePointDeltaCursorRepository } from '@/adapters/s3-sharepoint-delta-cursor-repository.adapter';
import { S3SharePointFileVersionIndexRepository } from '@/adapters/s3-sharepoint-file-version-index-repository.adapter';
import { S3SharePointManifestRepository } from '@/adapters/s3-sharepoint-manifest-repository.adapter';
import { SharePointBackupService } from '@/services/backup/backup.service';
import { SharePointDeletionService } from '@/services/deletion/deletion.service';
import { SharePointRestoreService } from '@/services/restore/restore.service';
import { SharePointSnapshotPruneService } from '@/services/retention/prune.service';
import { SharePointSaveService } from '@/services/save/save.service';
import { SharePointStatusService } from '@/services/status/status.service';
import { SharePointVerificationService } from '@/services/verification/verification.service';
import { SHAREPOINT_KEYS } from '@/services/shared/storage-keys';

const TENANT = 'tenant-test';
const SITE = 'contoso.sharepoint.com,site-guid,web-guid';

/** SharePoint's services over one encrypted in-memory bucket and a scripted library. */
export function sharepoint_chain_rig(): ChainRig {
  const bucket = versioned_tenant_bucket(TENANT);
  const drive = stub_graph_drive();
  const refused_downloads = new Set<string>();
  const connector = {
    ...stub_drive_restore_connector([{ drive_id: drive.drive_id, drive_name: 'Documents' }])
      .connector,
    fetch_delta: async (_drive: unknown, link?: string) => drive.delta(link),
    fetch_item_by_id: vi.fn(),
    download_file_content: async (item: { item_id: string; etag?: string }) => {
      if (refused_downloads.has(item.item_id)) throw new Error('the file is blocked');
      return Buffer.from(`${item.item_id}:${item.etag}`);
    },
    list_file_versions: async () => [],
  } as never;
  const manifests = new S3SharePointManifestRepository();
  const indexes = new S3SharePointFileVersionIndexRepository();
  const cursors = new S3SharePointDeltaCursorRepository();
  const { leases } = stub_owner_leases();
  const { factory, ctx } = bucket;
  const backups = new SharePointBackupService(
    factory,
    connector,
    manifests,
    indexes,
    cursors,
    leases,
  );
  const restores = new SharePointRestoreService(factory, connector, manifests, leases);
  const saves = new SharePointSaveService(factory, manifests);
  const verification = new SharePointVerificationService(factory, manifests, indexes);
  const prunes = new SharePointSnapshotPruneService(factory, manifests, indexes, leases);
  const deletion = new SharePointDeletionService(factory, manifests, leases);
  const status = new SharePointStatusService(factory, connector, manifests, cursors);
  const manifest_key = (snapshot_id: string): string =>
    SHAREPOINT_KEYS.manifest_key(SITE, snapshot_id);

  const save = async (snapshot_id: string, options: ChainReadOptions = {}) => {
    const output = new PassThrough();
    const chunks: Buffer[] = [];
    output.on('data', (chunk: Buffer) => chunks.push(chunk));
    output.on('error', () => undefined);
    const result = await saves.save_snapshot(TENANT, SITE, { snapshot_id, output, ...options });
    const names = [...read_zip_entries(Buffer.concat(chunks)).keys()];
    return { result, files: names.map((name) => name.split('/').at(-1)!).sort() };
  };
  return {
    bucket,
    overwrite: (key, data) => bucket.storage.put(key, data),
    move_clock: (milliseconds) => void vi.setSystemTime(Date.now() + milliseconds),
    put: drive.put_file,
    remove: drive.remove_file,
    refuse_content: (file) => {
      refused_downloads.add(`id-${file}`);
      return () => void refused_downloads.delete(`id-${file}`);
    },
    manifest_key,
    snapshot_summary_key: SHAREPOINT_KEYS.snapshot_summary_key(SITE),
    /** Runs a backup a second after the one before; the id is undefined when it wrote nothing. */
    back_up: async (options = {}) => {
      vi.advanceTimersByTime(1000);
      const result = await backups.backup_site(TENANT, SITE, options);
      return { id: result.snapshot?.snapshot_id ?? '', warnings: result.summary.warnings };
    },
    read_manifest: (snapshot_id) => manifests.read_manifest_at(ctx, manifest_key(snapshot_id)),
    restore: (snapshot_id, options = {}) =>
      restores.restore_sharepoint(TENANT, SITE, { snapshot_id, ...options }),
    items_of: async (snapshot_id, options) => (await save(snapshot_id, options)).files,
    verify: (snapshot_id) => verification.verify_sharepoint_snapshot(TENANT, SITE, snapshot_id),
    prune: (before) => prunes.prune_snapshots(TENANT, SITE, { before }),
    delete_snapshot: (snapshot_id) => deletion.delete_snapshot(TENANT, SITE, snapshot_id),
    erase: () => deletion.delete_site_data(TENANT, SITE),
    status: () => status.check_sharepoint_status(TENANT, SITE),
  };
}
