import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  SharePointDeltaCursorRepository,
  SharePointManifestRepository,
  SharePointStatusResult,
} from '@wisecom/atlas-types';
import {
  graph_error,
  stub_graph_client,
} from '@wisecom/atlas-types/testing/graph-traffic/stub-graph-client';
import { list_one_drive_snapshot } from '@wisecom/atlas-types/testing/drive/stub-drive-snapshot-listing';
import { latest_readable } from '@wisecom/atlas-types/testing/snapshot-manifests/readable-listing';
import { in_memory_tenant_context } from '@wisecom/atlas-types/testing/tenant-context/in-memory-tenant-context';
import { tenant_factory_for } from '@wisecom/atlas-types/testing/tenant-context/stub-tenant-context-factory';
import { logger } from '@wisecom/atlas-core/utils/logger';
import { GraphSharePointConnector } from '@/adapters/graph-sharepoint-connector.adapter';
import { SharePointStatusService } from '@/services/status/status.service';

const OWNER =
  'contoso.sharepoint.com,00000000-0000-0000-0000-000000000001,00000000-0000-0000-0000-000000000002';
const DELTA = 'https://graph.microsoft.com/v1.0/drives/drive-1/root/delta';
const CURRENT_LINK = `${DELTA}?$select=id,package,shared&token=saved`;
const NEXT_LINK = `${DELTA}?$select=id,package,shared&token=next`;
const PRE_SHARING_LINK = `${DELTA}?$select=id,package&token=saved`;
const PRE_PACKAGE_LINK = `${DELTA}?$select=id&token=saved`;

const REJECTED = graph_error(410, 'resyncRequired', 'Resync required.');

/**
 * Checks a library that was backed up under `saved_link` and is empty now, through the real connector.
 * Graph answers the saved link with `on_saved_link`, and a full listing with no items.
 */
async function status_of_emptied_library(
  saved_link: string,
  on_saved_link?: Error,
): Promise<SharePointStatusResult> {
  const { client } = stub_graph_client(({ url }) => {
    if (url === saved_link && on_saved_link) throw on_saved_link;
    return { value: [], '@odata.deltaLink': NEXT_LINK };
  });
  const connector = new GraphSharePointConnector(client as never);
  vi.spyOn(connector, 'list_document_libraries').mockResolvedValue([
    { drive_id: 'drive-1', drive_name: 'Documents' },
  ] as never);
  const { ctx } = in_memory_tenant_context('t');
  vi.spyOn(ctx.storage, 'list').mockImplementation(list_one_drive_snapshot());
  const service = new SharePointStatusService(
    tenant_factory_for(ctx),
    connector,
    {
      find_latest_readable: async () => latest_readable(undefined),
    } as unknown as SharePointManifestRepository,
    {
      load: async () => ({
        site_id: OWNER,
        delta_link_by_drive: { 'drive-1': saved_link },
        previous_kind_by_file_id: { 'file-1': 'file' },
      }),
    } as unknown as SharePointDeltaCursorRepository,
  );
  return service.check_sharepoint_status('t', OWNER);
}

describe('sharepoint status of an emptied library (issue #1224)', () => {
  beforeEach(() => {
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('is not up to date when Graph rejected the saved sync link', async () => {
    const result = await status_of_emptied_library(CURRENT_LINK, REJECTED);

    expect(result.is_up_to_date).toBe(false);
    expect(result.libraries[0]).toMatchObject({
      pending_changes: 0,
      checkpoint_expired: true,
      full_read_pending: true,
      is_up_to_date: false,
    });
  });

  it.each([
    ['the package facet', PRE_PACKAGE_LINK],
    ['sharing capture', PRE_SHARING_LINK],
  ])('is not up to date, nor expired, when the link predates %s', async (_field, link) => {
    const result = await status_of_emptied_library(link);

    expect(result.is_up_to_date).toBe(false);
    expect(result.libraries[0]).toMatchObject({
      pending_changes: 0,
      checkpoint_expired: false,
      full_read_pending: true,
      is_up_to_date: false,
    });
  });

  it('stays up to date when the saved sync link is valid', async () => {
    const result = await status_of_emptied_library(CURRENT_LINK);

    expect(result.is_up_to_date).toBe(true);
    expect(result.libraries[0]).toMatchObject({
      checkpoint_expired: false,
      full_read_pending: false,
      is_up_to_date: true,
    });
  });
});
