import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GraphUnavailableError, type MailboxRef, type SyncResult } from '@wisecom/atlas-types';
import {
  ATTEMPTS_PER_RETRY_CHAIN,
  GraphOutageFault,
  RETRY_BUDGET_SPAN_MS,
} from '@wisecom/atlas-types/testing/graph-traffic/graph-outage-fault';
import { graph_error } from '@wisecom/atlas-types/testing/graph-traffic/stub-graph-client';
import { rethrow_if_access_denied, with_graph_retry } from '@wisecom/atlas-m365-graph';
import { create_mailbox_sync_harness, make_delta, make_message } from './mailbox-sync.fixtures';
import type { MailboxSyncHarness } from './mailbox-sync.fixtures';

/**
 * Issue #1161: one message Graph never serves ended the whole mailbox run, on every run. It now
 * fails alone while Graph answers a cheap read of the mailbox.
 */

const OWNER = 'user@example.com';
const MIME = Buffer.from('Subject: Hi\r\n\r\nbody\r\n');
const PAGE = ['msg-1', 'msg-bad', 'msg-2'];

/** Two folders; `msg-bad`, in the first, answers through `serve_bad` and the rest are served. */
function seed(harness: MailboxSyncHarness, serve_bad: () => Promise<Buffer>): void {
  vi.mocked(harness.mock_connector.list_mail_folders).mockResolvedValue(
    ['folder-1', 'folder-2'].map((folder_id) => ({
      folder_id,
      display_name: folder_id,
      folder_path: folder_id,
      total_item_count: 3,
    })),
  );
  vi.mocked(harness.mock_connector.fetch_delta).mockImplementation(async (_mailbox, folder_id) =>
    make_delta(
      (folder_id === 'folder-1' ? PAGE : ['msg-3']).map((id) => make_message(id, `{"id":"${id}"}`)),
      `https://delta/${folder_id}/1`,
    ),
  );
  harness.mock_connector.fetch_mime = vi.fn(async (_mailbox: MailboxRef, id: string) =>
    id === 'msg-bad' ? serve_bad() : MIME,
  );
}

async function run_backup(harness: MailboxSyncHarness): Promise<unknown> {
  const run = harness.service.sync_mailbox('t', OWNER).catch((err: unknown) => err);
  await vi.advanceTimersByTimeAsync(RETRY_BUDGET_SPAN_MS);
  return run;
}

/** What the connector throws when Graph answers a message with a missing-grant code. */
async function refuse_message(): Promise<never> {
  const refusal = graph_error(403, 'ErrorAccessDenied', 'Access is denied.');
  rethrow_if_access_denied(refusal);
  throw refusal;
}

/** The delta links the run saved. */
function saved_links(harness: MailboxSyncHarness): Record<string, string> | undefined {
  return vi.mocked(harness.mock_cursors.save).mock.lastCall?.[1].delta_links;
}

function committed_ids(harness: MailboxSyncHarness): string[] {
  return vi
    .mocked(harness.mock_manifests.save)
    .mock.calls.flatMap(([, manifest]) => manifest.entries.map((entry) => entry.object_id));
}

describe('an Outlook backup with one message Graph never serves', () => {
  let harness: MailboxSyncHarness;

  beforeEach(() => {
    vi.useFakeTimers();
    harness = create_mailbox_sync_harness();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('names a message that always answers 503 and stores everything else', async () => {
    const bad = new GraphOutageFault();
    seed(harness, () => with_graph_retry(bad.send));
    harness.mock_connector.probe_availability = vi.fn(async () => undefined);

    const outcome = await run_backup(harness);

    expect(outcome).not.toBeInstanceOf(Error);
    expect((outcome as SyncResult).summary.folder_errors).toEqual([
      expect.stringContaining('message msg-bad: original MIME not captured'),
    ]);
    expect(committed_ids(harness)).toEqual(expect.arrayContaining(['msg-1', 'msg-2', 'msg-3']));
    expect(bad.requests).toBe(ATTEMPTS_PER_RETRY_CHAIN);
    // The folder keeps no link past the message, so the next run asks for it again.
    expect(saved_links(harness)).toEqual({ 'folder-2': 'https://delta/folder-2/1' });
  });

  it('names a message refused with a missing-grant code while the mailbox is readable', async () => {
    seed(harness, refuse_message);
    harness.mock_connector.probe_availability = vi.fn(async () => undefined);

    const outcome = await run_backup(harness);

    expect(outcome).not.toBeInstanceOf(Error);
    expect((outcome as SyncResult).summary.folder_errors).toEqual([
      expect.stringMatching(/msg-bad.*refused this item with 403 ErrorAccessDenied/),
    ]);
    expect(committed_ids(harness)).toEqual(expect.arrayContaining(['msg-1', 'msg-2', 'msg-3']));
    expect(saved_links(harness)).toEqual({ 'folder-2': 'https://delta/folder-2/1' });
  });

  it('still fails the folder on a missing grant when the mailbox itself is refused', async () => {
    seed(harness, refuse_message);
    harness.mock_connector.probe_availability = vi.fn(refuse_message);

    const outcome = await run_backup(harness);

    expect((outcome as SyncResult).summary.folder_errors).toEqual([
      expect.stringMatching(/^folder-1: Microsoft Graph returned 403 Forbidden/),
    ]);
    expect(committed_ids(harness)).toEqual(['msg-3']);
  });

  it('still ends the run as an outage when the mailbox does not answer either', async () => {
    const graph = new GraphOutageFault();
    seed(harness, () => with_graph_retry(graph.send));
    harness.mock_connector.probe_availability = vi.fn(async () => with_graph_retry(graph.send));

    await expect(run_backup(harness)).resolves.toBeInstanceOf(GraphUnavailableError);
    expect(graph.requests).toBe(ATTEMPTS_PER_RETRY_CHAIN + 1);
  });
});
