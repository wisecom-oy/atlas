import 'reflect-metadata';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  DrivePermission,
  ObjectStorage,
  SharePointDeltaCursor,
  SharePointSnapshotManifest,
} from '@wisecom/atlas-types';
import { tenant_factory_for } from '@wisecom/atlas-types/testing/tenant-context/stub-tenant-context-factory';
import {
  stub_drive_stores,
  stub_graph_drive,
  type StubDriveItem,
  type StubGraphDrive,
} from '@wisecom/atlas-types/testing/drive/stub-drive-backup-rig';
import {
  GraphOutageFault,
  RETRY_BUDGET_SPAN_MS,
} from '@wisecom/atlas-types/testing/graph-traffic/graph-outage-fault';
import { stub_owner_leases } from '@wisecom/atlas-types/testing/stub-owner-leases';
import { with_graph_retry } from '@wisecom/atlas-m365-graph';
import { SharePointBackupService } from '@/services/backup/backup.service';

/**
 * Issue #1157: a library that throws partway loses its entries and keeps its old delta link, but
 * the tracking of the files it had already processed used to be saved with the cursor. The replayed
 * delta then classified those files as unchanged, so no snapshot ever listed them. The OneDrive twin
 * is `failed-drive-tracking-rollback.test.ts` (issue #433).
 */
const SITE = 'contoso.sharepoint.com,site-guid,web-guid';
const TRACKING_FIELDS = [
  'previous_path_by_file_id',
  'previous_name_by_file_id',
  'previous_etag_by_file_id',
  'previous_kind_by_file_id',
  'permission_digest_by_item_id',
  'folder_color_by_item_id',
] as const;

/** An S3 `503 SlowDown` after the SDK's retries, as the AWS SDK raises it. */
const STORAGE_FAILURE = Object.assign(new Error('Please reduce your request rate'), {
  name: 'SlowDown',
  $metadata: { httpStatusCode: 503, attempts: 3 },
});

type Fault = 'outage' | 'storage';

/** A site of two libraries whose processing can be broken at one named file. */
function harness() {
  const libraries = [stub_graph_drive('library-1'), stub_graph_drive('library-2')];
  const stores = stub_drive_stores<SharePointSnapshotManifest, SharePointDeltaCursor>(
    'sharepoint',
    SITE,
  );
  const graph = new GraphOutageFault();
  const broken: { file_name?: string; by?: Fault } = {};
  const put = stores.ctx.storage.put.bind(stores.ctx.storage);
  stores.ctx.storage.put = (async (key: string, body: Buffer, ...rest: unknown[]) => {
    const breaks =
      broken.by === 'storage' &&
      key.startsWith('sharepoint/data/') &&
      body.toString().startsWith(`id-${broken.file_name}:`);
    if (breaks) throw STORAGE_FAILURE;
    return (put as (...args: unknown[]) => Promise<void>)(key, body, ...rest);
  }) as ObjectStorage['put'];
  const library_of = ({ drive_id }: { drive_id: string }): StubGraphDrive =>
    libraries.find((library) => library.drive_id === drive_id)!;
  const connector = {
    list_document_libraries: async () =>
      libraries.map(({ drive_id }) => ({ drive_id, drive_name: drive_id })),
    fetch_delta: async (ref: { drive_id: string }, link?: string) => library_of(ref).delta(link),
    fetch_item_permissions: async (drive_id: string, item_ids: readonly string[]) =>
      new Map(item_ids.map((id) => [id, library_of({ drive_id }).permissions_of(id) ?? []])),
    download_file_content: async (item: StubDriveItem) =>
      Buffer.from(`${item.item_id}:${item.etag}`),
    // A download outage is recorded against its file; one met here fails the library.
    list_file_versions: async (_drive_id: string, item_id: string) =>
      broken.by === 'outage' && item_id === `id-${broken.file_name}`
        ? await with_graph_retry(graph.send)
        : [],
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

  /** Runs one backup to its end. An outage rejects with its error, which is returned. */
  const run = async (force_full = false): Promise<unknown> => {
    const outcome = service
      .backup_site('tenant-1', SITE, { force_full })
      .catch((err: unknown) => err);
    await vi.advanceTimersByTimeAsync(RETRY_BUDGET_SPAN_MS);
    return await outcome;
  };
  const run_failing_at = async (file_name: string, by: Fault): Promise<void> => {
    Object.assign(broken, { file_name, by });
    await run();
    delete broken.by;
  };
  const cursor = (): SharePointDeltaCursor => stores.saved_cursors.at(-1)!;
  return { libraries, stores, run, run_failing_at, cursor };
}

type Harness = ReturnType<typeof harness>;

/** The live files whose newest snapshot entry is missing or older than the file, by name. */
function files_not_backed_up({ stores, libraries }: Harness): string[] {
  const newest_etag = new Map<string, string | undefined>();
  for (const { entries } of stores.stored_manifests()) {
    for (const entry of entries) newest_etag.set(entry.file_id, entry.etag);
  }
  return libraries
    .flatMap((library) => library.delta().items)
    .filter((item) => newest_etag.get(item.item_id) !== item.etag)
    .map((item) => item.file_name);
}

/** The per-item tracking a saved cursor carries, by field. */
function tracking_of(cursor: SharePointDeltaCursor): Record<string, unknown> {
  return Object.fromEntries(TRACKING_FIELDS.map((field) => [field, cursor[field]]));
}

const FAILURES = [
  { by: 'outage', at: 'first library', index: 0 },
  { by: 'outage', at: 'later library', index: 1 },
  { by: 'storage', at: 'first library', index: 0 },
  { by: 'storage', at: 'later library', index: 1 },
] as const;

const GRANTS: DrivePermission[] = [{ roles: ['read'], granted_to: { type: 'user', id: 'user-1' } }];

describe('a library that fails partway (issue #1157)', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it.each(FAILURES)('$by in the $at: the next run of a first backup misses no file', async (f) => {
    const h = harness();
    h.libraries.forEach((library, index) => {
      for (const n of [1, 2, 3, 4]) library.put_file(`L${index}-${n}.docx`);
    });

    await h.run_failing_at(`L${f.index}-3.docx`, f.by);
    expect(files_not_backed_up(h)).toContain(`L${f.index}-1.docx`);
    await h.run();

    expect(files_not_backed_up(h)).toEqual([]);
  });

  it.each(FAILURES)('$by in the $at: the next incremental run misses no change', async (f) => {
    const h = harness();
    h.libraries.forEach((library, index) => {
      for (const n of [1, 2, 3, 4]) library.put_file(`L${index}-${n}.docx`);
    });
    await h.run();
    const library = h.libraries[f.index]!;
    library.put_file(`L${f.index}-1.docx`);
    library.share_file(`L${f.index}-2.docx`, GRANTS);
    library.put_file(`L${f.index}-new.docx`);
    library.put_file(`L${f.index}-last.docx`);
    const before = tracking_of(h.cursor());

    await h.run_failing_at(`L${f.index}-last.docx`, f.by);
    expect(tracking_of(h.cursor())).toEqual(before);
    await h.run();

    expect(files_not_backed_up(h)).toEqual([]);
  });

  it('a full run repairs a site whose cursor tracks a file no snapshot lists', async () => {
    const h = harness();
    for (const n of [1, 2]) h.libraries[0]!.put_file(`L0-${n}.docx`);
    await h.run();
    // What 7.2.0 to 7.6.1 left behind: the file is tracked at its current ETag, its entry is lost.
    const [manifest] = h.stores.stored_manifests();
    const entries = manifest!.entries.filter((entry) => entry.file_name !== 'L0-1.docx');
    await h.stores.save_manifest(h.stores.ctx, { ...manifest!, entries });
    await h.run();
    expect(files_not_backed_up(h)).toEqual(['L0-1.docx']);

    await h.run(true);

    expect(files_not_backed_up(h)).toEqual([]);
  });
});
