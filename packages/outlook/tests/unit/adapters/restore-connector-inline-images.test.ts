/**
 * Issue #1163. An inline image shows in the body only when its attachment carries the content id
 * the body links to. The upload session for an image of 3 MiB or more sent neither the content id
 * nor the inline flag, so the image became a listed attachment the body could not find. A create
 * refused with 413 did not say how large the request was.
 */
import 'reflect-metadata';
import type { Client } from '@microsoft/microsoft-graph-client';
import { describe, expect, it } from 'vitest';
import type { AttachmentUpload } from '@wisecom/atlas-types';
import {
  graph_error,
  stub_graph_client,
} from '@wisecom/atlas-types/testing/graph-traffic/stub-graph-client';
import { GraphRestoreConnector } from '@/adapters/graph-restore-connector.adapter';

const MAILBOX = { tenant_id: 't', mailbox_id: 'user@example.com' };
const MIB = 1024 * 1024;

function image(bytes: number, overrides: Partial<AttachmentUpload> = {}): AttachmentUpload {
  return {
    name: 'picture.png',
    content_type: 'image/png',
    content: Buffer.alloc(bytes, 1),
    is_inline: true,
    content_id: 'picture@example.com',
    ...overrides,
  };
}

/** The body of the first POST made while adding one attachment. */
async function first_post_of(attachment: AttachmentUpload): Promise<unknown> {
  const graph = stub_graph_client(() => ({ uploadUrl: 'https://upload.example.com/s' }));
  const connector = new GraphRestoreConnector(graph.client as unknown as Client);
  await connector.add_attachment(MAILBOX, 'msg-1', attachment);
  return graph.calls.find((call) => call.method === 'post')?.body;
}

describe('GraphRestoreConnector inline images (issue #1163)', () => {
  it('sends the inline flag and content id with a small image', async () => {
    expect(await first_post_of(image(16))).toMatchObject({
      isInline: true,
      contentId: 'picture@example.com',
    });
  });

  it('sends the inline flag and content id in the upload session of a large image', async () => {
    expect(await first_post_of(image(3 * MIB))).toEqual({
      AttachmentItem: {
        attachmentType: 'file',
        name: 'picture.png',
        size: 3 * MIB,
        isInline: true,
        contentId: 'picture@example.com',
      },
    });
  });

  it('opens the session of a listed attachment without a content id as not inline', async () => {
    const { content_id: _omitted, ...listed } = image(3 * MIB, { is_inline: false });

    expect(await first_post_of(listed)).toEqual({
      AttachmentItem: {
        attachmentType: 'file',
        name: 'picture.png',
        size: 3 * MIB,
        isInline: false,
      },
    });
  });
});

describe('GraphRestoreConnector create refused with 413 (issue #1163)', () => {
  function refusing(status: number, code: string): GraphRestoreConnector {
    const graph = stub_graph_client(() => {
      throw graph_error(status, code, '');
    });
    return new GraphRestoreConnector(graph.client as unknown as Client);
  }

  it('names the size of the message create request, in bytes sent', async () => {
    const body = { body: { contentType: 'text', content: 'ä'.repeat(2_500_000) } };
    const sent = Buffer.byteLength(JSON.stringify(body));

    const refusal = await refusing(413, 'RequestEntityTooLarge')
      .create_message(MAILBOX, 'folder-1', body)
      .catch((err: unknown) => err);

    expect(refusal).toMatchObject({ statusCode: 413, code: 'RequestEntityTooLarge' });
    expect((refusal as Error).message).toContain('5.00 MB');
    expect((refusal as Error).message).toContain(`${sent} bytes`);
  });

  it('names the size of a refused attachment create', async () => {
    await expect(
      refusing(413, 'RequestEntityTooLarge').add_attachment(MAILBOX, 'msg-1', image(3_000_000)),
    ).rejects.toThrow(/4\.00 MB \(4000\d{3} bytes\)/);
  });

  it('leaves every other refusal as Graph sent it', async () => {
    const refusal = await refusing(400, 'ErrorInvalidRequest')
      .create_message(MAILBOX, 'folder-1', {})
      .catch((err: unknown) => err);

    expect((refusal as Error).message).not.toContain('bytes');
  });
});
