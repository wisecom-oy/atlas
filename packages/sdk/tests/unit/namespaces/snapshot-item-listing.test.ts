import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AtlasInstance, AtlasInstanceConfig, LogSink } from '@wisecom/atlas-types';
import { UnreadableObjectsError } from '@wisecom/atlas-types';
import { logger } from '@wisecom/atlas-core/utils/logger';
import { createAtlasInstance } from '@/instance-lifecycle/atlas-instance.adapter';

const OWNER = '00000000-0000-0000-0000-000000000001';
/** The form a site's snapshots are stored under. */
const SITE = '00000000-0000-0000-0000-000000000002,00000000-0000-0000-0000-000000000003';
const CONFIG: AtlasInstanceConfig = {
  tenantId: 'test-tenant-id',
  clientId: 'cid',
  clientSecret: 'csecret',
  s3Endpoint: 'http://localhost:9000',
  s3AccessKey: 'ak',
  s3SecretKey: 'sk',
  encryptionPassphrase: '<redacted>'.repeat(2),
};

async function* two_pages(): AsyncGenerator<{ size_bytes: number }[]> {
  logger.info('reading the chain');
  yield [{ size_bytes: 1 }, { size_bytes: 2 }];
  yield [{ size_bytes: 3 }];
}

const outlook = { list_snapshot_items: vi.fn() };
const onedrive = { list_onedrive_snapshot_items: vi.fn() };
const sharepoint = { list_sharepoint_snapshot_items: vi.fn() };
const mocks: Record<string, unknown> = {
  CatalogUseCase: outlook,
  OneDriveCatalogUseCase: onedrive,
  SharePointCatalogUseCase: sharepoint,
};

vi.mock('@/container', () => ({
  create_container_from_config: vi.fn(() => ({
    get: vi.fn((token: symbol) => mocks[token.description!] ?? {}),
  })),
}));

const WORKLOADS = [
  {
    name: 'outlook',
    list_items: outlook.list_snapshot_items,
    addressed_to: ['test-tenant-id', 'snap-1'],
    open: (atlas: AtlasInstance, options?: { pageSize?: number }) =>
      atlas.outlook.listSnapshotItems('snap-1', options),
  },
  {
    name: 'onedrive',
    list_items: onedrive.list_onedrive_snapshot_items,
    addressed_to: ['test-tenant-id', OWNER, 'snap-1'],
    open: (atlas: AtlasInstance, options?: { pageSize?: number }) =>
      atlas.onedrive.listSnapshotItems(OWNER, 'snap-1', options),
  },
  {
    name: 'sharepoint',
    list_items: sharepoint.list_sharepoint_snapshot_items,
    addressed_to: ['test-tenant-id', SITE, 'snap-1'],
    open: (atlas: AtlasInstance, options?: { pageSize?: number }) =>
      atlas.sharepoint.listSnapshotItems(`contoso.sharepoint.com,${SITE}`, 'snap-1', options),
  },
];

async function collect(pages: AsyncIterable<unknown[]>): Promise<unknown[][]> {
  const collected: unknown[][] = [];
  for await (const page of pages) collected.push(page);
  return collected;
}

describe.each(WORKLOADS)('listSnapshotItems of $name (issue #1169)', (workload) => {
  const { name, list_items, addressed_to, open } = workload;

  beforeEach(() => {
    vi.clearAllMocks();
    list_items.mockImplementation(two_pages);
  });

  it('yields camelCase pages, of up to 1,000 items by default', async () => {
    const pages = await collect(open(createAtlasInstance(CONFIG)));

    expect(pages).toEqual([[{ sizeBytes: 1 }, { sizeBytes: 2 }], [{ sizeBytes: 3 }]]);
    expect(list_items).toHaveBeenCalledWith(...addressed_to, 1_000);
  });

  it('passes the requested page size on', async () => {
    await collect(open(createAtlasInstance(CONFIG), { pageSize: 50 }));

    expect(list_items).toHaveBeenCalledWith(...addressed_to, 50);
  });

  it.each([0, -1, 1.5, Number.NaN])('refuses a page size of %s', async (page_size) => {
    const pages = open(createAtlasInstance(CONFIG), { pageSize: page_size });

    await expect(collect(pages)).rejects.toThrow(
      new TypeError(
        `${name}.listSnapshotItems requires pageSize to be a whole number of at least 1`,
      ),
    );
    expect(list_items).not.toHaveBeenCalled();
  });

  it('rejects on the first page when the chain cannot be resolved', async () => {
    const refusal = new UnreadableObjectsError('chain refused', ['key-1']);
    list_items.mockImplementation(async function* () {
      throw refusal;
      yield [];
    });

    await expect(collect(open(createAtlasInstance(CONFIG)))).rejects.toBe(refusal);
  });

  it("logs each step to the instance's sink, though it runs after the call returned", async () => {
    const lines: unknown[] = [];
    const sink = { info: (...args: unknown[]) => lines.push(args) } as unknown as LogSink;

    await collect(open(createAtlasInstance({ ...CONFIG, logger: sink })));

    expect(JSON.stringify(lines)).toContain('reading the chain');
    expect(JSON.stringify(lines)).toContain('listSnapshotItems');
  });

  it('ends the listing when the caller stops early', async () => {
    let closed = false;
    list_items.mockImplementation(async function* () {
      try {
        yield [{ size_bytes: 1 }];
        yield [{ size_bytes: 2 }];
      } finally {
        closed = true;
      }
    });

    for await (const _page of open(createAtlasInstance(CONFIG))) break;

    expect(closed).toBe(true);
  });
});
