import type { ChainReadOptions, OneDriveBackupOptions } from '@wisecom/atlas-types';
import { PassThrough } from 'node:stream';
import { vi } from 'vitest';
import type { ChainRig, RigBackup } from '@wisecom/atlas-types/testing/snapshot-chain/chain-rig';
import { stub_graph_drive } from '@wisecom/atlas-types/testing/drive/stub-drive-backup-rig';
import { stub_drive_restore_connector } from '@wisecom/atlas-types/testing/drive/stub-drive-restore-connector';
import { stub_owner_leases } from '@wisecom/atlas-types/testing/stub-owner-leases';
import { versioned_tenant_bucket } from '@wisecom/atlas-types/testing/tenant-context/versioned-tenant-bucket';
import { read_zip_entries } from '@wisecom/atlas-types/testing/zip-entry-reader';
import { S3OneDriveDeltaCursorRepository } from '@/adapters/s3-onedrive-delta-cursor-repository.adapter';
import { S3OneDriveFileVersionIndexRepository } from '@/adapters/s3-onedrive-file-version-index-repository.adapter';
import { S3OneDriveManifestRepository } from '@/adapters/s3-onedrive-manifest-repository.adapter';
import { OneDriveBackupService } from '@/services/backup/backup.service';
import { OneDriveDeletionService } from '@/services/deletion/deletion.service';
import { OneDriveRestoreService } from '@/services/restore/restore.service';
import { OneDriveSnapshotPruneService } from '@/services/retention/prune.service';
import { OneDriveSaveService } from '@/services/save/save.service';
import { OneDriveStatusService } from '@/services/status/status.service';
import { OneDriveVerificationService } from '@/services/verification/verification.service';
import { ONEDRIVE_KEYS } from '@/services/shared/storage-keys';

const TENANT = 'tenant-test';
const OWNER = '00000000-0000-0000-0000-00000000abcd';

/** The shared chain rig with OneDrive's backup options. */
export interface OneDriveChainRig extends ChainRig {
  readonly back_up: (options?: OneDriveBackupOptions) => Promise<RigBackup>;
}

/** OneDrive's services over one encrypted in-memory bucket and a scripted drive. */
export function onedrive_chain_rig(): OneDriveChainRig {
  const bucket = versioned_tenant_bucket(TENANT);
  const drive = stub_graph_drive();
  const refused_downloads = new Set<string>();
  const connector = {
    ...stub_drive_restore_connector([{ drive_id: drive.drive_id, drive_name: 'OneDrive' }])
      .connector,
    fetch_delta: async (_drive: unknown, link?: string) => drive.delta(link),
    fetch_item_by_id: vi.fn(),
    download_file_content: async (item: { item_id: string; etag?: string }) => {
      if (refused_downloads.has(item.item_id)) throw new Error('the file is blocked');
      return Buffer.from(`${item.item_id}:${item.etag}`);
    },
    list_file_versions: async () => [],
  } as never;
  const manifests = new S3OneDriveManifestRepository();
  const indexes = new S3OneDriveFileVersionIndexRepository();
  const cursors = new S3OneDriveDeltaCursorRepository();
  const { leases } = stub_owner_leases();
  const { factory, ctx } = bucket;
  const backups = new OneDriveBackupService(
    factory,
    connector,
    manifests,
    indexes,
    cursors,
    leases,
  );
  const restores = new OneDriveRestoreService(factory, connector, manifests, leases);
  const saves = new OneDriveSaveService(factory, manifests);
  const verification = new OneDriveVerificationService(factory, manifests, indexes);
  const prunes = new OneDriveSnapshotPruneService(factory, manifests, indexes, leases);
  const deletion = new OneDriveDeletionService(factory, manifests, leases);
  const status = new OneDriveStatusService(factory, connector, manifests, cursors);
  const manifest_key = (snapshot_id: string): string =>
    ONEDRIVE_KEYS.manifest_key(OWNER, snapshot_id);

  const save = async (snapshot_id: string, options: ChainReadOptions = {}) => {
    const output = new PassThrough();
    const chunks: Buffer[] = [];
    output.on('data', (chunk: Buffer) => chunks.push(chunk));
    output.on('error', () => undefined);
    const result = await saves.save_snapshot(TENANT, OWNER, { snapshot_id, output, ...options });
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
    snapshot_summary_key: ONEDRIVE_KEYS.snapshot_summary_key(OWNER),
    /** Runs a backup a second after the one before; the id is undefined when it wrote nothing. */
    back_up: async (options = {}) => {
      vi.advanceTimersByTime(1000);
      const result = await backups.backup_onedrive(TENANT, OWNER, options);
      return { id: result.snapshot?.snapshot_id ?? '', warnings: result.summary.warnings };
    },
    read_manifest: (snapshot_id) => manifests.read_manifest_at(ctx, manifest_key(snapshot_id)),
    restore: (snapshot_id, options = {}) =>
      restores.restore_onedrive(TENANT, OWNER, { snapshot_id, ...options }),
    items_of: async (snapshot_id, options) => (await save(snapshot_id, options)).files,
    verify: (snapshot_id) => verification.verify_onedrive_snapshot(TENANT, OWNER, snapshot_id),
    prune: (before) => prunes.prune_snapshots(TENANT, OWNER, { before }),
    delete_snapshot: (snapshot_id) => deletion.delete_snapshot(TENANT, OWNER, snapshot_id),
    erase: () => deletion.delete_owner_data(TENANT, OWNER),
    status: () => status.check_onedrive_status(TENANT, OWNER),
  };
}
