import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Client, HTTPMessageHandler } from '@microsoft/microsoft-graph-client';
import { run_with_abort_signal } from '@wisecom/atlas-core/services/shared/graph-traffic/graph-request-context';
import { LARGE_FILE_THRESHOLD } from '@wisecom/atlas-drive/backup/content-capture/large-file-threshold';
import type { DriveDeltaItem, DriveFileVersion } from '@wisecom/atlas-drive/drive-ports';
import type { DriveStorageKeys } from '@wisecom/atlas-drive/shared/storage-keys';
import { store_version_content } from '@wisecom/atlas-drive/versioning/version-content-store';
import type { TenantContext } from '@wisecom/atlas-types';
import { queued_graph_fetch } from '@wisecom/atlas-types/testing/graph-traffic/queued-graph-fetch';
import { stalled_binary_response } from '@wisecom/atlas-types/testing/graph-traffic/stalled-binary-response';
import { stub_tenant_create_cipher } from '@wisecom/atlas-types/testing/tenant-context/stub-tenant-create-cipher';
import { stub_tenant_create_content_hmac } from '@wisecom/atlas-types/testing/tenant-context/stub-tenant-create-content-hmac';
import { GraphOneDriveConnector } from '@/adapters/graph-onedrive-connector.adapter';

/**
 * Issue #1135: cancelling a run while a version's body was stalled left the capture waiting for
 * undici's body timeout. The capture has to end with the cancellation itself, so the run reports an
 * interruption rather than a version that failed to download.
 */
const KEYS = {
  data_key: (owner_id: string, checksum: string) => `onedrive/data/${owner_id}/${checksum}`,
  data_prefix_for: (owner_id: string) => `onedrive/data/${owner_id}/`,
  staging_key: (owner_id: string, item_id: string) => `onedrive/staging/${owner_id}/${item_id}`,
} as unknown as DriveStorageKeys;

const ITEM = { item_id: 'item-1', drive_id: 'drive-1', file_name: 'Report.bin' } as DriveDeltaItem;

const abort_upload = vi.fn(async () => undefined);
let begin_upload: () => Promise<void>;

beforeEach(() => {
  vi.useFakeTimers();
  abort_upload.mockClear();
  begin_upload = async () => undefined;
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function tenant_context(): TenantContext {
  return {
    storage: {
      begin_multipart_upload: async () => {
        await begin_upload();
        return { upload_part: vi.fn(), complete: vi.fn(), abort: abort_upload };
      },
    },
    create_cipher: stub_tenant_create_cipher,
    create_content_hmac: stub_tenant_create_content_hmac,
  } as unknown as TenantContext;
}

/** Captures one version whose body stalls, cancels the run after a second, returns the outcome. */
async function cancel_capture_of(size_bytes: number) {
  const stalled = stalled_binary_response(Buffer.from('first chunk'));
  vi.stubGlobal('fetch', queued_graph_fetch(stalled.response).fetch);
  const run = new AbortController();
  const client = Client.initWithMiddleware({ middleware: new HTTPMessageHandler() });
  const scope = {
    keys: KEYS,
    connector: new GraphOneDriveConnector(client),
    ctx: tenant_context(),
    owner_id: 'owner-1',
    abort_signal: run.signal,
  };
  const settled = vi.fn();
  run_with_abort_signal(run.signal, () =>
    store_version_content(scope, ITEM, { version_id: 'v2', size_bytes } as DriveFileVersion),
  ).then(settled, settled);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(settled).not.toHaveBeenCalled();

  const stop = new Error('Ctrl+C');
  run.abort(stop);
  await vi.advanceTimersByTimeAsync(0);
  return { settled, stop, body_closed: stalled.cancelled };
}

describe('store_version_content on a cancelled run (issue #1135)', () => {
  it('ends a streamed capture with the cancellation and removes its upload', async () => {
    const { settled, stop, body_closed } = await cancel_capture_of(LARGE_FILE_THRESHOLD);

    expect(settled).toHaveBeenCalledExactlyOnceWith(stop);
    expect(body_closed()).toBe(true);
    expect(abort_upload).toHaveBeenCalledOnce();
  });

  it('ends a buffered capture with the cancellation', async () => {
    const { settled, stop, body_closed } = await cancel_capture_of(1024);

    expect(settled).toHaveBeenCalledExactlyOnceWith(stop);
    expect(body_closed()).toBe(true);
  });

  it('closes the body when the run is cancelled before the first read', async () => {
    // The upload is still being opened when the run is cancelled, so nothing has read the body.
    begin_upload = () => new Promise<void>((resolve) => setTimeout(resolve, 5_000));

    const { settled, stop, body_closed } = await cancel_capture_of(LARGE_FILE_THRESHOLD);
    expect(body_closed()).toBe(true);
    await vi.advanceTimersByTimeAsync(5_000);

    expect(settled).toHaveBeenCalledExactlyOnceWith(stop);
    expect(abort_upload).toHaveBeenCalledOnce();
  });
});
