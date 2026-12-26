import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';
import type { Container } from 'inversify';
import {
  ONEDRIVE_VERSION_RESTORE_USE_CASE_TOKEN,
  SHAREPOINT_VERSION_RESTORE_USE_CASE_TOKEN,
  SHAREPOINT_CONNECTOR_TOKEN,
  USER_IDENTITY_RESOLVER_TOKEN,
  type OneDriveSdkVersionRestoreOptions,
} from '@wisecom/atlas-types';
import { create_onedrive_api } from '@/namespaces/onedrive/onedrive-api.factory';
import { create_sharepoint_api } from '@/namespaces/sharepoint/sharepoint-api.factory';

const TENANT = 'tenant-1';
const OWNER_ID = '00000000-0000-0000-0000-000000000000';
const RESULT = { files_restored: 1, files_skipped: 0, restored: [], errors: [] };

/** One workload's `restoreVersion`, with the use case and every lookup it could make recorded. */
interface CutoffSurface {
  readonly restore_version: (options: unknown) => Promise<unknown>;
  readonly use_case: ReturnType<typeof vi.fn>;
  readonly graph_lookup: ReturnType<typeof vi.fn>;
}

function container_with(services: ReadonlyMap<symbol, unknown>): Container {
  return { get: (token: symbol) => services.get(token) ?? {} } as unknown as Container;
}

function onedrive_surface(): CutoffSurface {
  const use_case = vi.fn().mockResolvedValue(RESULT);
  const graph_lookup = vi.fn().mockResolvedValue({ object_id: OWNER_ID });
  const api = create_onedrive_api(
    TENANT,
    container_with(
      new Map<symbol, unknown>([
        [ONEDRIVE_VERSION_RESTORE_USE_CASE_TOKEN, { restore_onedrive_version: use_case }],
        [USER_IDENTITY_RESOLVER_TOKEN, { resolve_user: graph_lookup }],
      ]),
    ),
  );
  return {
    restore_version: (options) =>
      api.restoreVersion('user@example.com', options as OneDriveSdkVersionRestoreOptions),
    use_case,
    graph_lookup,
  };
}

function sharepoint_surface(): CutoffSurface {
  const use_case = vi.fn().mockResolvedValue(RESULT);
  const graph_lookup = vi.fn().mockResolvedValue({ site_id: `${OWNER_ID},${OWNER_ID}` });
  const api = create_sharepoint_api(
    TENANT,
    container_with(
      new Map<symbol, unknown>([
        [SHAREPOINT_VERSION_RESTORE_USE_CASE_TOKEN, { restore_sharepoint_version: use_case }],
        [SHAREPOINT_CONNECTOR_TOKEN, { resolve_site: graph_lookup }],
      ]),
    ),
  );
  return {
    restore_version: (options) =>
      api.restoreVersion(
        'https://contoso.sharepoint.com/sites/example',
        options as OneDriveSdkVersionRestoreOptions,
      ),
    use_case,
    graph_lookup,
  };
}

/**
 * Issue #1211: an invalid `before` excluded no version, so a rollback to before an incident
 * uploaded the versions from after it.
 */
describe.each([
  ['onedrive', onedrive_surface],
  ['sharepoint', sharepoint_surface],
])('%s.restoreVersion() before', (workload, create_surface) => {
  const refusal = new RegExp(
    `^${workload}\\.restoreVersion\\(\\) requires before to be a valid Date`,
  );

  describe.each([
    ['a bulk rollback', { placement: 'in-place' }],
    ['one file', { fileRef: '/Documents/a.docx' }],
    ['one exact version', { fileRef: '/Documents/a.docx', versionId: '1.0' }],
  ])('of %s', (_scope, scope) => {
    it.each([
      ['an invalid Date', new Date('not a date')],
      ['an ISO 8601 string', '2026-03-10T00:00:00Z'],
      ['epoch milliseconds', 1_773_100_800_000],
      ['null', null],
      ['a look-alike object', { getTime: (): number => 0 }],
    ])('refuses %s before any lookup or restore', async (_case, before) => {
      const { restore_version, use_case, graph_lookup } = create_surface();
      const attempt = restore_version({ ...scope, before });

      await expect(attempt).rejects.toBeInstanceOf(TypeError);
      await expect(attempt).rejects.toThrow(refusal);
      expect(graph_lookup).not.toHaveBeenCalled();
      expect(use_case).not.toHaveBeenCalled();
    });
  });

  it('accepts a valid Date created in another realm, as a test runner or worker does', async () => {
    const { restore_version, use_case } = create_surface();
    const before = runInNewContext('new Date(0)') as Date;

    await restore_version({ before });

    expect(use_case.mock.calls[0]?.[2]).toMatchObject({ before });
  });

  it('treats an undefined before as not given', async () => {
    const { restore_version, use_case } = create_surface();

    await restore_version({ fileRef: '/a.docx', versionId: '1.0', before: undefined });

    expect(use_case).toHaveBeenCalledOnce();
  });
});
