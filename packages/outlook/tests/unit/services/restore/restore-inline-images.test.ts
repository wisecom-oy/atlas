/**
 * Issue #1163. Restore replaced every `cid:` image with a base64 `data:` URI in the body of the
 * create request. The request grew by a third more than the images, and Exchange Online stores a
 * `data:` URI of 1 MiB or more as an `<img>` with no source, so the picture was lost from a
 * message reported as restored. The body keeps its `cid:` links and the images go up as inline
 * attachments.
 */
import { describe, expect, it, vi } from 'vitest';
import type { ManifestEntry, RestoreConnector, TenantContext } from '@wisecom/atlas-types';
import { restore_one_entry } from '@/services/restore/restore-execution-orchestrator';
import { parse_mime_message } from '@/services/shared/mime-message-parser';
import { sha } from './mime-entry.fixtures';

const MAILBOX = 'target@corp.example.com';
const MIB = 1024 * 1024;

interface ImagePart {
  readonly name: string;
  readonly content: Buffer;
  readonly content_id?: string;
  readonly disposition?: 'inline' | 'attachment';
}

/** One image part, with its bytes in base64 lines as Exchange writes them. */
function image_part(image: ImagePart): string[] {
  return [
    '--REL',
    `Content-Type: image/png; name="${image.name}"`,
    ...(image.disposition
      ? [`Content-Disposition: ${image.disposition}; filename="${image.name}"`]
      : []),
    ...(image.content_id ? [`Content-ID: <${image.content_id}>`] : []),
    'Content-Transfer-Encoding: base64',
    '',
    image.content.toString('base64').replace(/.{76}/g, '$&\r\n'),
    '',
  ];
}

/** An HTML message with its images beside it in `multipart/related`. */
function mime_with_images(html: string, images: readonly ImagePart[]): Buffer {
  return Buffer.from(
    [
      'From: sender@example.com',
      'Subject: pictures',
      'MIME-Version: 1.0',
      'Content-Type: multipart/related; boundary="REL"',
      '',
      '--REL',
      'Content-Type: text/html; charset="utf-8"',
      '',
      html,
      '',
      ...images.flatMap(image_part),
      '--REL--',
      '',
    ].join('\r\n'),
  );
}

/** Restores one MIME message and returns the create body and the uploads it produced. */
async function restore(mime: Buffer) {
  const create_message = vi.fn<RestoreConnector['create_message']>(async () => 'new-msg');
  const add_attachment = vi.fn<RestoreConnector['add_attachment']>(async () => undefined);
  const entry: ManifestEntry = {
    object_id: 'msg-1',
    storage_key: 'data/u/mime',
    checksum: sha(mime),
    size_bytes: mime.length,
    folder_id: 'f1',
    payload_format: 'mime',
  };
  const outcome = await restore_one_entry(
    {
      ctx: {
        storage: { get: async () => mime },
        decrypt: (data: Buffer) => data,
      } as unknown as TenantContext,
      restore_connector: { create_message, add_attachment } as unknown as RestoreConnector,
      tenant_id: 't',
      target_mailbox: MAILBOX,
    },
    'target-folder',
    entry,
  );
  const payload = create_message.mock.calls[0]![2];
  const uploads = add_attachment.mock.calls.map(([, , upload]) => upload);
  return {
    outcome,
    uploads,
    html: (payload['body'] as { content: string }).content,
    request_bytes: Buffer.byteLength(JSON.stringify(payload)),
  };
}

describe('restore of a MIME message with inline images (issue #1163)', () => {
  it('sends 10 MB of images as inline attachments, not in the create request', async () => {
    const images = [3.4, 3.4, 3.2].map((mib, i) => ({
      name: `picture-${i}.png`,
      content: Buffer.alloc(Math.round(mib * MIB), i + 1),
      content_id: `picture-${i}@example.com`,
      disposition: 'inline' as const,
    }));
    const html = `<p>${images.map((i) => `<img src="cid:${i.content_id}">`).join('')}</p>`;

    const {
      html: restored,
      request_bytes,
      uploads,
      outcome,
    } = await restore(mime_with_images(html, images));

    expect(request_bytes).toBeLessThan(10_000);
    for (const image of images) expect(restored).toContain(`src="cid:${image.content_id}"`);
    expect(uploads.map((u) => [u.name, u.is_inline, u.content_id, sha(u.content)])).toEqual(
      images.map((i) => [i.name, true, i.content_id, sha(i.content)]),
    );
    expect(outcome.report.attachments_uploaded).toEqual({ file: 0, inline: 3 });
  });

  it('keeps every part and link when content ids repeat, are missing, or match nothing', async () => {
    const png = (byte: number): Buffer => Buffer.alloc(16, byte);
    const html =
      '<img src="cid:twice@x"><img src="cid:absent@x"><img src="cid:listed@x">' +
      '<img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=">';

    const { html: restored, uploads } = await restore(
      mime_with_images(html, [
        { name: 'first.png', content: png(1), content_id: 'twice@x', disposition: 'inline' },
        { name: 'second.png', content: png(2), content_id: 'twice@x', disposition: 'inline' },
        { name: 'no-id.png', content: png(3), disposition: 'inline' },
        { name: 'unused.png', content: png(4), content_id: 'unused@x', disposition: 'inline' },
        { name: 'listed.png', content: png(5), content_id: 'listed@x', disposition: 'attachment' },
      ]),
    );

    expect(restored.trim()).toBe(html);
    expect(uploads.map((u) => [u.name, u.is_inline, u.content_id, u.content[0]])).toEqual([
      ['first.png', true, 'twice@x', 1],
      ['second.png', true, 'twice@x', 2],
      ['no-id.png', true, undefined, 3],
      ['unused.png', true, 'unused@x', 4],
      ['listed.png', false, 'listed@x', 5],
    ]);
  });

  it('leaves the parse that `outlook read` displays with data: images', async () => {
    const content = Buffer.alloc(16, 7);
    const mime = mime_with_images('<img src="cid:logo@x">', [
      { name: 'logo.png', content, content_id: 'logo@x', disposition: 'inline' },
    ]);

    const parsed = await parse_mime_message(mime);

    expect(parsed.html).toContain(`src="data:image/png;base64,${content.toString('base64')}"`);
  });
});
