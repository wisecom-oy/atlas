import 'reflect-metadata';

import { describe, expect, it } from 'vitest';
import type {
  DriveOwnerRef,
  SharePointDeltaCursor,
  SharePointSnapshotManifest,
} from '@wisecom/atlas-types';
import {
  stub_drive_stores,
  stub_graph_drive,
} from '@wisecom/atlas-types/testing/drive/stub-drive-backup-rig';
import { stub_owner_leases } from '@wisecom/atlas-types/testing/stub-owner-leases';
import { tenant_factory_for } from '@wisecom/atlas-types/testing/tenant-context/stub-tenant-context-factory';

import { SharePointBackupService } from '@/services/backup/backup.service';
import { SharePointSiteTreeBackupService } from '@/services/backup/site-tree-backup.service';
import { SharePointStatusService } from '@/services/status/status.service';

/**
 * Issue #1083: backup and status read only the site and library they were asked about. The site
 * travels in a ref's `owner_id`.
 */

const TENANT = 'tenant-1';
const OWNER =
  'contoso.sharepoint.com,00000000-0000-0000-0000-00000000abcd,00000000-0000-0000-0000-00000000abce';

/** One connector read and the ref it named. */
interface RefCall {
  readonly method: string;
  readonly ref: DriveOwnerRef & { readonly drive_id?: string };
}

/** Backup and status services over one library holding a file, recording every ref they send. */
function harness() {
  const drive = stub_graph_drive();
  drive.put_file('Budget.xlsx');
  const stores = stub_drive_stores<SharePointSnapshotManifest, SharePointDeltaCursor>(
    'sharepoint',
    OWNER,
  );
  const calls: RefCall[] = [];
  const connector = {
    list_subsites: async (ref: DriveOwnerRef) => {
      calls.push({ method: 'list_subsites', ref });
      return { sites: [], warnings: [], errors: [] };
    },
    list_document_libraries: async (ref: DriveOwnerRef) => {
      calls.push({ method: 'list_document_libraries', ref });
      return [{ drive_id: drive.drive_id, drive_name: 'Documents' }];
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
    list_readable_snapshots_by_site: stores.list_readable_snapshots,
  };
  const cursors = { load: stores.load_cursor, save: stores.save_cursor };
  const versions = {
    load_version_watermarks: stores.load_version_watermarks,
    write_run_index: stores.write_run_index,
  };
  const backup = new SharePointBackupService(
    factory,
    connector as never,
    manifests as never,
    versions as never,
    cursors as never,
    stub_owner_leases().leases,
  );
  return {
    calls,
    drive_id: drive.drive_id,
    backup,
    site_tree: new SharePointSiteTreeBackupService(connector as never, backup),
    status: new SharePointStatusService(
      factory,
      connector as never,
      manifests as never,
      cursors as never,
    ),
  };
}

/** The reads one backup of `OWNER` makes, in order. */
function backup_reads(drive_id: string): RefCall[] {
  return [
    { method: 'list_document_libraries', ref: { tenant_id: TENANT, owner_id: OWNER } },
    { method: 'fetch_delta', ref: { tenant_id: TENANT, owner_id: OWNER, drive_id } },
  ];
}

describe('SharePoint reads name the site and its library (issue #1083)', () => {
  it('sends every backup read to the backed-up site', async () => {
    const h = harness();

    await h.backup.backup_site(TENANT, OWNER);

    expect(h.calls).toEqual(backup_reads(h.drive_id));
  });

  it('lists the subsites of the site a tree backup was asked about', async () => {
    const h = harness();

    await h.site_tree.backup_site_tree(TENANT, OWNER, {});

    expect(h.calls).toEqual([
      { method: 'list_subsites', ref: { tenant_id: TENANT, owner_id: OWNER } },
      ...backup_reads(h.drive_id),
    ]);
  });

  it('sends every status peek read to the checked site, normalised', async () => {
    const h = harness();
    await h.backup.backup_site(TENANT, OWNER);
    h.calls.length = 0;

    await h.status.check_sharepoint_status(TENANT, OWNER.toUpperCase());

    expect(h.calls).toEqual(backup_reads(h.drive_id));
  });
});
