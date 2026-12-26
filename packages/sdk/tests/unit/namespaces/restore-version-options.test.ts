import { describe, expect, it, vi } from 'vitest';
import type { Container } from 'inversify';
import {
  ONEDRIVE_VERSION_RESTORE_USE_CASE_TOKEN,
  SHAREPOINT_VERSION_RESTORE_USE_CASE_TOKEN,
  type OneDriveSdkVersionRestoreOptions,
} from '@wisecom/atlas-types';
import { create_onedrive_api } from '@/namespaces/onedrive/onedrive-api.factory';
import { create_sharepoint_api } from '@/namespaces/sharepoint/sharepoint-api.factory';

const TENANT = 'tenant-1';
const OWNER_ID = '00000000-0000-0000-0000-000000000000';
const SITE_ID = `contoso.sharepoint.com,${OWNER_ID},11111111-1111-1111-1111-111111111111`;
const RESULT = { files_restored: 1, files_skipped: 0, restored: [], errors: [] };

type RestoreVersion = (options?: OneDriveSdkVersionRestoreOptions) => Promise<unknown>;

/** One workload's `restoreVersion`, called as a consumer does, over a stubbed version restore. */
interface VersionRestoreSurface {
  readonly restore_version: RestoreVersion;
  readonly use_case: ReturnType<typeof vi.fn>;
  readonly source_id: string;
}

function container_with(token: symbol, service: unknown): Container {
  return {
    get: (requested: symbol) => (requested === token ? service : {}),
  } as unknown as Container;
}

function onedrive_surface(): VersionRestoreSurface {
  const use_case = vi.fn().mockResolvedValue(RESULT);
  const api = create_onedrive_api(
    TENANT,
    container_with(ONEDRIVE_VERSION_RESTORE_USE_CASE_TOKEN, { restore_onedrive_version: use_case }),
  );
  return {
    restore_version: (options) => api.restoreVersion(OWNER_ID, options!),
    use_case,
    source_id: OWNER_ID,
  };
}

function sharepoint_surface(): VersionRestoreSurface {
  const use_case = vi.fn().mockResolvedValue(RESULT);
  const api = create_sharepoint_api(
    TENANT,
    container_with(SHAREPOINT_VERSION_RESTORE_USE_CASE_TOKEN, {
      restore_sharepoint_version: use_case,
    }),
  );
  return {
    restore_version: (options) => api.restoreVersion(SITE_ID, options!),
    use_case,
    // The use cases take the canonical id, without the hostname part.
    source_id: SITE_ID.split(',').slice(1).join(','),
  };
}

/**
 * Issue #1159: `restoreVersion()` acts on the version index, not on a snapshot, and its published
 * options have no `snapshotId`, yet both methods refused every call without one.
 */
describe.each([
  ['onedrive', onedrive_surface],
  ['sharepoint', sharepoint_surface],
])('%s.restoreVersion() options', (workload, create_surface) => {
  it('restores one exact version without a snapshotId', async () => {
    const { restore_version, use_case, source_id } = create_surface();

    await expect(
      restore_version({ fileRef: '/Documents/a.docx', versionId: '1.0' }),
    ).resolves.toMatchObject({ filesRestored: 1 });

    expect(use_case).toHaveBeenCalledWith(TENANT, source_id, {
      file_ref: '/Documents/a.docx',
      version_id: '1.0',
    });
  });

  it('restores to a cutoff without a snapshotId, passing the date through intact', async () => {
    const { restore_version, use_case, source_id } = create_surface();
    const before = new Date('2026-01-02T03:04:05.000Z');

    await restore_version({ before, pathPrefix: '/Documents', placement: 'in-place' });

    expect(use_case).toHaveBeenCalledWith(TENANT, source_id, {
      before,
      path_prefix: '/Documents',
      placement: 'in-place',
    });
  });

  it.each([
    ['omitted', undefined],
    ['null', null],
    ['a string', '1.0'],
  ])('refuses options that are %s before any restore', async (_case, options) => {
    const { restore_version, use_case } = create_surface();
    const attempt = restore_version(options as unknown as OneDriveSdkVersionRestoreOptions);

    await expect(attempt).rejects.toBeInstanceOf(TypeError);
    await expect(attempt).rejects.toThrow(
      new RegExp(`^${workload}\\.restoreVersion\\(\\) requires an options object$`),
    );
    expect(use_case).not.toHaveBeenCalled();
  });
});
