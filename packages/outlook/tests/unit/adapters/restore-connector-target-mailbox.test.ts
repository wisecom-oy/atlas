/**
 * Issue #1083. Every Graph write a restore sends addresses the mailbox named in its `MailboxRef`,
 * including the upload session a large attachment opens inside `add_attachment`.
 */
import 'reflect-metadata';
import type { Client } from '@microsoft/microsoft-graph-client';
import { describe, expect, it, vi } from 'vitest';
import type { MailboxRef } from '@wisecom/atlas-types';
import {
  stub_graph_client,
  type GraphCall,
} from '@wisecom/atlas-types/testing/graph-traffic/stub-graph-client';
import { GraphRestoreConnector } from '@/adapters/graph-restore-connector.adapter';

vi.mock('@wisecom/atlas-core/utils/logger', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const TARGET: MailboxRef = { tenant_id: 'tenant-1', mailbox_id: 'target@example.com' };
const SESSION_URL = 'https://upload.example.com/session-1';
const MIB = 1024 * 1024;

/** A connector whose creates all succeed, and the Graph calls it sent. */
function recording_connector(): { connector: GraphRestoreConnector; calls: GraphCall[] } {
  const graph = stub_graph_client((call: GraphCall) => {
    if (call.method === 'post') return { id: 'new-id', uploadUrl: SESSION_URL };
    if (call.method === 'get') return { value: [] };
    return {};
  });
  return {
    connector: new GraphRestoreConnector(graph.client as unknown as Client),
    calls: graph.calls,
  };
}

/** The Graph URLs a write sent, leaving out the upload session's own chunk URL. */
function mailbox_urls(calls: readonly GraphCall[]): string[] {
  return calls.map((call) => call.url).filter((url) => url !== SESSION_URL);
}

function attachment(bytes: number) {
  return {
    name: 'Report.docx',
    content_type: 'application/octet-stream',
    content: Buffer.alloc(bytes, 1),
    is_inline: false,
  };
}

describe('GraphRestoreConnector writes into the mailbox its ref names (issue #1083)', () => {
  it.each([
    ['create_mail_folder', (c: GraphRestoreConnector) => c.create_mail_folder(TARGET, 'Restore')],
    [
      'create_mail_folder under a parent',
      (c: GraphRestoreConnector) => c.create_mail_folder(TARGET, 'Inbox', 'parent-1'),
    ],
    ['create_message', (c: GraphRestoreConnector) => c.create_message(TARGET, 'folder-1', {})],
    [
      'add_attachment inline',
      (c: GraphRestoreConnector) => c.add_attachment(TARGET, 'msg-1', attachment(1024)),
    ],
    [
      'add_attachment through an upload session',
      (c: GraphRestoreConnector) => c.add_attachment(TARGET, 'msg-1', attachment(3.5 * MIB)),
    ],
  ])('%s addresses the target mailbox', async (_label, write) => {
    const { connector, calls } = recording_connector();

    await write(connector);

    const urls = mailbox_urls(calls);
    expect(urls.length).toBeGreaterThan(0);
    for (const url of urls) expect(url).toMatch(/^\/users\/target@example\.com\//);
  });

  it('opens the upload session for a large attachment on the target message', async () => {
    const { connector, calls } = recording_connector();

    await connector.add_attachment(TARGET, 'msg-1', attachment(3.5 * MIB));

    expect(calls.filter((call) => call.method === 'post').map((call) => call.url)).toEqual([
      '/users/target@example.com/messages/msg-1/attachments/createUploadSession',
    ]);
    expect(calls.filter((call) => call.method === 'put').length).toBeGreaterThan(0);
  });
});
