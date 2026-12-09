import 'reflect-metadata';

import { describe, expect, it } from 'vitest';
import type {
  DriveOwnerRef,
  OneDriveDeltaCursor,
  OneDriveSnapshotManifest,
} from '@wisecom/atlas-types';
import {
  stub_drive_stores,
  stub_graph_drive,
} from '@wisecom/atlas-types/testing/drive/stub-drive-backup-rig';
import { stub_owner_leases } from '@wisecom/atlas-types/testing/stub-owner-leases';
import { tenant_factory_for } from '@wisecom/atlas-types/testing/tenant-context/stub-tenant-context-factory';

import { OneDriveBackupService } from '@/services/backup/backup.service';
import { OneDriveStatusService } from '@/services/status/status.service';

/** Issue #1083: backup and status read only the owner and drive they were asked about. */

const TENANT = 'tenant-1';
const OWNER = '00000000-0000-0000-0000-00000000abcd';

/** One connector read and the ref it named. */
interface RefCall {
  readonly method: string;
  readonly ref: DriveOwnerRef & { readonly drive_id?: string };
}

/** Backup and status services over one drive holding a file, recording every ref they send. */
function harness() {
  const drive = stub_graph_drive();
  drive.put_file('Budget.xlsx');
  const stores = stub_drive_stores<OneDriveSnapshotManifest, OneDriveDeltaCursor>(
    'onedrive',
    OWNER,
  );
  const calls: RefCall[] = [];
  const connector = {
    list_drives: async (ref: DriveOwnerRef) => {
      calls.push({ method: 'list_drives', ref });
      return [{ drive_id: drive.drive_id, drive_name: 'OneDrive' }];
    },
    fetch_delta: async (ref: RefCall['ref'], link?: string) => {
      calls.push({ method: 'fetch_delta', ref });
      return drive.delta(link);
    },
    download_file_content: async (item: { item_id: string }) => Buffer.from(item.item_id),
    list_file_versions: async () => [],
  };
  const factory = tenant_factory_for(stores.ctx);
  const manifests = {
    save: stores.save_manifest,
    find_latest_readable: stores.find_latest_readable,
    list_readable_snapshots_by_owner: stores.list_readable_snapshots,
  };
  const cursors = { load: stores.load_cursor, save: stores.save_cursor };
  const versions = {
    load_version_watermarks: stores.load_version_watermarks,
    write_run_index: stores.write_run_index,
  };
  return {
    calls,
    drive_id: drive.drive_id,
    backup: new OneDriveBackupService(
      factory,
      connector as never,
      manifests as never,
      versions as never,
      cursors as never,
      stub_owner_leases().leases,
    ),
    status: new OneDriveStatusService(
      factory,
      connector as never,
      manifests as never,
      cursors as never,
    ),
  };
}

describe('OneDrive reads name the owner and its drive (issue #1083)', () => {
  it('sends every backup read to the backed-up owner', async () => {
    const h = harness();

    await h.backup.backup_onedrive(TENANT, OWNER);

    expect(h.calls).toEqual([
      { method: 'list_drives', ref: { tenant_id: TENANT, owner_id: OWNER } },
      { method: 'fetch_delta', ref: { tenant_id: TENANT, owner_id: OWNER, drive_id: h.drive_id } },
    ]);
  });

  it('sends every status peek read to the checked owner, normalised', async () => {
    const h = harness();
    await h.backup.backup_onedrive(TENANT, OWNER);
    h.calls.length = 0;

    await h.status.check_onedrive_status(TENANT, OWNER.toUpperCase());

    expect(h.calls).toEqual([
      { method: 'list_drives', ref: { tenant_id: TENANT, owner_id: OWNER } },
      { method: 'fetch_delta', ref: { tenant_id: TENANT, owner_id: OWNER, drive_id: h.drive_id } },
    ]);
  });
});
