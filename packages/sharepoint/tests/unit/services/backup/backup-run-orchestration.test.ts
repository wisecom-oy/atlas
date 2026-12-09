import 'reflect-metadata';

import { describe, expect, it } from 'vitest';
import type { SharePointDeltaCursor, SharePointSnapshotManifest } from '@wisecom/atlas-types';
import { tenant_factory_for } from '@wisecom/atlas-types/testing/tenant-context/stub-tenant-context-factory';
import {
  stub_drive_stores,
  stub_graph_drive,
} from '@wisecom/atlas-types/testing/drive/stub-drive-backup-rig';
import { stub_owner_leases } from '@wisecom/atlas-types/testing/stub-owner-leases';

import { SharePointBackupService } from '@/services/backup/backup.service';

/** Issue #1088: how one SharePoint backup run is put together. */
const SITE = 'contoso.sharepoint.com,site-guid,web-guid';

function harness() {
  const drive = stub_graph_drive('library-documents');
  const stores = stub_drive_stores<SharePointSnapshotManifest, SharePointDeltaCursor>(
    'sharepoint',
    SITE,
  );
  const connector = {
    list_document_libraries: async () => [{ drive_id: drive.drive_id, drive_name: 'Documents' }],
    fetch_delta: async (_tenant: string, _site: string, _drive: string, link?: string) =>
      drive.delta(link),
    fetch_item_by_id: async () => undefined,
    download_file_content: async (item: { item_id: string; etag?: string }) =>
      Buffer.from(`${item.item_id}:${item.etag}`),
    list_file_versions: async () => [],
  };
  const service = new SharePointBackupService(
    tenant_factory_for(stores.ctx),
    connector as never,
    {
      save: stores.save_manifest,
      find_latest_readable: stores.find_latest_readable,
      list_readable_snapshots_by_site: stores.list_readable_snapshots,
    } as never,
    {
      load_version_watermarks: stores.load_version_watermarks,
      write_run_index: stores.write_run_index,
    } as never,
    { load: stores.load_cursor, save: stores.save_cursor } as never,
    stub_owner_leases().leases,
  );
  return { drive, service };
}

describe('SharePoint backup run orchestration (issue #1088)', () => {
  it('reports a run stopped while it finalises as interrupted, not complete', async () => {
    const h = harness();
    h.drive.put_file('Report.docx');
    let stop_requested = false;

    const result = await h.service.backup_site('tenant-1', SITE, {
      // The stop lands once the scan is over, so only the check after the scan can see it.
      on_progress: (event) => {
        if (event.phase === 'finalizing') stop_requested = true;
      },
      should_interrupt: () => stop_requested,
    });

    expect(result.interrupted).toBe(true);
    expect(result.summary.healthy).toBe(false);
  });
});
