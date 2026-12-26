import 'reflect-metadata';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AuthError,
  GraphUnavailableError,
  type OneDriveBackupResult,
  type OneDriveDeltaCursor,
  type OneDriveSnapshotManifest,
} from '@wisecom/atlas-types';
import { tenant_factory_for } from '@wisecom/atlas-types/testing/tenant-context/stub-tenant-context-factory';
import {
  stub_drive_stores,
  stub_graph_drive,
} from '@wisecom/atlas-types/testing/drive/stub-drive-backup-rig';
import {
  GraphOutageFault,
  RETRY_BUDGET_SPAN_MS,
} from '@wisecom/atlas-types/testing/graph-traffic/graph-outage-fault';
import { graph_error } from '@wisecom/atlas-types/testing/graph-traffic/stub-graph-client';
import { stub_owner_leases } from '@wisecom/atlas-types/testing/stub-owner-leases';
import { rethrow_if_access_denied, with_graph_retry } from '@wisecom/atlas-m365-graph';
import { OneDriveBackupService } from '@/services/backup/backup.service';

/**
 * Issue #1161: one file Graph never serves, or whose version list it refuses, ended the whole
 * OneDrive run, on every run. The file now fails alone, is named, and stays owed to the next run.
 */
const OWNER = '00000000-0000-0000-0000-00000000abcd';
const BAD = 'id-bad.docx';

function harness() {
  const drive = stub_graph_drive('drive-1');
  for (const name of ['a.docx', 'bad.docx', 'z.docx']) drive.put_file(name);
  const faults = {
    download: undefined as (() => Promise<never>) | undefined,
    versions: undefined as (() => Promise<never>) | undefined,
  };
  const probe = vi.fn(async (): Promise<void> => undefined);
  const stores = stub_drive_stores<OneDriveSnapshotManifest, OneDriveDeltaCursor>(
    'onedrive',
    OWNER,
  );
  const listed_versions: string[] = [];
  const connector = {
    probe_availability: probe,
    list_drives: async () => [{ drive_id: 'drive-1', drive_name: 'drive-1' }],
    fetch_delta: async (_ref: unknown, link?: string) => drive.delta(link),
    fetch_item_by_id: async (_ref: unknown, id: string) =>
      drive.delta().items.find((item) => item.item_id === id),
    download_file_content: async (item: { item_id: string }) =>
      item.item_id === BAD && faults.download
        ? faults.download()
        : Buffer.from(item.item_id.slice(0, 8).padEnd(8)),
    list_file_versions: async (_drive_id: string, item_id: string) => {
      listed_versions.push(item_id);
      return item_id === BAD && faults.versions ? faults.versions() : [];
    },
  };
  const service = new OneDriveBackupService(
    tenant_factory_for(stores.ctx),
    connector as never,
    {
      save: stores.save_manifest,
      find_latest_readable: stores.find_latest_readable,
      list_readable_snapshots_by_owner: stores.list_readable_snapshots,
    } as never,
    {
      load_version_watermarks: stores.load_version_watermarks,
      write_run_index: stores.write_run_index,
    } as never,
    { load: stores.load_cursor, save: stores.save_cursor } as never,
    stub_owner_leases().leases,
  );
  /** Runs one backup while simulated time covers a retry budget. */
  const run = async (): Promise<OneDriveBackupResult> => {
    const outcome = service.backup_onedrive('tenant-1', OWNER).then(
      (result) => ({ result }),
      (error: unknown) => ({ error }),
    );
    await vi.advanceTimersByTimeAsync(RETRY_BUDGET_SPAN_MS);
    const settled = await outcome;
    if ('error' in settled) throw settled.error;
    return settled.result;
  };
  return { faults, probe, stores, listed_versions, run };
}

type Harness = ReturnType<typeof harness>;

const stored_names = (h: Harness): string[] =>
  (h.stores.stored_manifests().at(-1)?.entries ?? []).map((entry) => entry.file_name);
const cursor = (h: Harness): OneDriveDeltaCursor | undefined => h.stores.saved_cursors.at(-1);

/** What the download executor throws for a 403 with a missing-grant code. */
async function refuse_as_missing_grant(): Promise<never> {
  const refusal = graph_error(403, 'accessDenied', 'Access denied');
  rethrow_if_access_denied(refusal, ['Files.Read.All']);
  throw refusal;
}

describe('a OneDrive backup with one file Graph never serves (#1161)', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it.each([400, 403, 404, 409, 423])(
    'keeps the file and names it when its version list answers %i',
    async (status) => {
      const h = harness();
      h.faults.versions = async () => {
        throw graph_error(status, 'accessDenied', 'Refused');
      };

      const result = await h.run();

      expect(stored_names(h)).toEqual(['a.docx', 'bad.docx', 'z.docx']);
      expect(result.summary.errors).toEqual([
        expect.stringContaining(`Version list of bad.docx (${BAD}) could not be read`),
      ]);
      expect(result.summary.healthy).toBe(false);
      expect(cursor(h)?.delta_link_by_drive['drive-1']).toBeDefined();

      // Delta does not list the file again, and its versions are still asked for.
      h.listed_versions.length = 0;
      const second = await h.run();
      expect(h.listed_versions).toEqual([BAD]);
      expect(second.summary.errors).toEqual([expect.stringContaining('bad.docx')]);

      h.faults.versions = undefined;
      const third = await h.run();
      expect(third.summary.errors).toEqual([]);
      expect(third.summary.healthy).toBe(true);
    },
  );

  it('keeps the file and names it when its version list always answers 503', async () => {
    const h = harness();
    const versions = new GraphOutageFault();
    h.faults.versions = () => with_graph_retry(versions.send);

    const result = await h.run();

    expect(stored_names(h)).toEqual(['a.docx', 'bad.docx', 'z.docx']);
    expect(result.summary.errors).toEqual([expect.stringContaining('bad.docx')]);
  });

  it('owes a file whose download always answers 503 without spending an attempt', async () => {
    const h = harness();
    const download = new GraphOutageFault();
    h.faults.download = () => with_graph_retry(download.send);

    const result = await h.run();

    expect(stored_names(h)).toEqual(['a.docx', 'z.docx']);
    expect(result.summary.warnings).toEqual([expect.stringContaining('bad.docx')]);
    expect(result.summary.healthy).toBe(false);
    expect(cursor(h)?.failed_items?.[BAD]?.attempts).toBe(0);

    h.faults.download = undefined;
    expect((await h.run()).summary.healthy).toBe(true);
    expect(stored_names(h)).toEqual(['bad.docx']);
  });

  it('owes a file refused with a missing-grant code while the drive is readable', async () => {
    const h = harness();
    h.faults.download = refuse_as_missing_grant;

    const result = await h.run();

    expect(stored_names(h)).toEqual(['a.docx', 'z.docx']);
    expect(result.summary.errors).toEqual([]);
    expect(result.summary.warnings).toEqual([
      expect.stringMatching(/bad\.docx.*refused this item with 403 accessDenied/),
    ]);
    expect(cursor(h)?.failed_items?.[BAD]?.attempts).toBe(1);
  });

  it('still fails the drive on a missing grant when the drive itself is refused', async () => {
    const h = harness();
    h.faults.download = refuse_as_missing_grant;
    h.probe.mockImplementation(refuse_as_missing_grant);

    const outcome = await h.run().catch((err: unknown) => err);

    const errors =
      outcome instanceof AuthError
        ? [outcome.message]
        : (outcome as OneDriveBackupResult).summary.errors;
    expect(errors).toEqual([expect.stringContaining('Files.Read.All')]);
    expect(cursor(h)?.delta_link_by_drive['drive-1']).toBeUndefined();
  });

  it('still ends the run as an outage when the drive does not answer either', async () => {
    const h = harness();
    const graph = new GraphOutageFault();
    h.faults.versions = () => with_graph_retry(graph.send);
    h.probe.mockImplementation(() => with_graph_retry(graph.send));

    await expect(h.run()).rejects.toBeInstanceOf(GraphUnavailableError);
    expect(cursor(h)?.delta_link_by_drive['drive-1']).toBeUndefined();
  });
});
