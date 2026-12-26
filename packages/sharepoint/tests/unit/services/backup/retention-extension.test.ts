import 'reflect-metadata';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { stub_graph_drive } from '@wisecom/atlas-types/testing/drive/stub-drive-backup-rig';
import {
  back_up_healthy,
  content_keys,
  DAY_MS,
  expected_date,
  EXTENDING,
  locks,
  start_retention_step,
  type RetentionRig,
} from '@wisecom/atlas-types/testing/retention-extension/retention-rig';
import { RETENTION_SCENARIOS } from '@wisecom/atlas-types/testing/retention-extension/retention-scenarios';
import { stub_owner_leases } from '@wisecom/atlas-types/testing/stub-owner-leases';
import { in_memory_tenant_context } from '@wisecom/atlas-types/testing/tenant-context/in-memory-tenant-context';
import { tenant_factory_for } from '@wisecom/atlas-types/testing/tenant-context/stub-tenant-context-factory';
import { S3SharePointDeltaCursorRepository } from '@/adapters/s3-sharepoint-delta-cursor-repository.adapter';
import { S3SharePointFileVersionIndexRepository } from '@/adapters/s3-sharepoint-file-version-index-repository.adapter';
import { S3SharePointManifestRepository } from '@/adapters/s3-sharepoint-manifest-repository.adapter';
import { SharePointBackupService } from '@/services/backup/backup.service';
import { VERSIONS } from './version-capture.fixtures';

const OWNER = 'contoso.sharepoint.com,site-guid,web-guid';

function sharepoint_retention_rig(versions: typeof VERSIONS = []): RetentionRig {
  const bucket = in_memory_tenant_context();
  const drive = stub_graph_drive();
  const connector = {
    list_document_libraries: async () => [{ drive_id: drive.drive_id, drive_name: 'Documents' }],
    fetch_delta: async (_drive: unknown, link?: string) => drive.delta(link),
    fetch_item_by_id: vi.fn(),
    download_file_content: async (item: { item_id: string; etag?: string }) =>
      Buffer.from(`${item.item_id}:${item.etag}`),
    list_file_versions: async () => versions,
    download_file_version: async (_drive: string, item: string, version: string, size = 0) =>
      Buffer.alloc(size, `${item}@${version}`),
  } as never;
  const service = new SharePointBackupService(
    tenant_factory_for(bucket.ctx),
    connector,
    new S3SharePointManifestRepository(),
    new S3SharePointFileVersionIndexRepository(),
    new S3SharePointDeltaCursorRepository(),
    stub_owner_leases().leases,
  );
  return {
    bucket,
    is_chain: true,
    is_content: (key) => key.startsWith('sharepoint/data/'),
    move_clock: (milliseconds) => void vi.setSystemTime(Date.now() + milliseconds),
    put: drive.put_file,
    back_up: async (options = {}) => {
      vi.advanceTimersByTime(1000);
      const result = await service.backup_site('tenant-1', OWNER, options);
      const { healthy, errors } = result.summary;
      return { healthy, errors, report: result.retention_extension };
    },
  };
}

beforeEach(() => vi.useFakeTimers({ toFake: ['Date'] }));
afterEach(() => vi.useRealTimers());

describe('a SharePoint backup that extends retention (issue #1214)', () => {
  it.each(RETENTION_SCENARIOS)('$name', ({ run }) => run(sharepoint_retention_rig()));

  it('extends the file versions of the newest snapshot only, and every live file', async () => {
    const rig = sharepoint_retention_rig(VERSIONS);
    start_retention_step(rig);
    rig.put('a');
    await back_up_healthy(rig, EXTENDING);
    const first_date = expected_date();
    expect(content_keys(rig)).toHaveLength(3);
    rig.put('b');
    await back_up_healthy(rig, EXTENDING);
    expect(content_keys(rig)).toHaveLength(6);
    rig.move_clock(31 * DAY_MS);

    await back_up_healthy(rig, EXTENDING);

    const ends = content_keys(rig).map((key) => locks(rig).get(key));
    expect(ends.filter((end) => end === expected_date())).toHaveLength(4);
    expect(ends.filter((end) => end === first_date)).toHaveLength(2);
  });
});
