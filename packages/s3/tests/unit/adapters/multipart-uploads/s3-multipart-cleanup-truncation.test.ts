import { describe, it, expect, vi } from 'vitest';
import { abort_incomplete_multipart_uploads } from '@/adapters/multipart-uploads/s3-multipart-cleanup';

/**
 * Issue #1076: a truncated listing page without a continuation marker must stop the sweep. Without
 * the guard the upload listing relisted its first page forever, and the part listing answered
 * "no recent part", which aborts an upload that may still be receiving parts.
 */

const BUCKET = 'test-bucket';
const PREFIX = 'onedrive/staging/owner-1/';
const CUTOFF = new Date('2026-03-15T12:00:00Z');
const OLD = new Date('2026-03-14T09:00:00Z');
const RUNAWAY_LIMIT = 20;

type Responder = (name: string) => Record<string, unknown>;

function client_with(responder: Responder): { client: never; send: ReturnType<typeof vi.fn> } {
  const send = vi.fn(async (command: { constructor: { name: string } }) => {
    if (send.mock.calls.length > RUNAWAY_LIMIT) throw new Error('runaway listing');
    return responder(command.constructor.name);
  });
  return { client: { send } as never, send };
}

function names_sent(send: ReturnType<typeof vi.fn>): string[] {
  return send.mock.calls.map(
    (call) => (call[0] as { constructor: { name: string } }).constructor.name,
  );
}

describe('multipart sweep on a truncated listing without a marker (issue #1076)', () => {
  it('fails on a truncated upload listing instead of relisting it forever', async () => {
    const { client, send } = client_with(() => ({ Uploads: [], IsTruncated: true }));

    await expect(
      abort_incomplete_multipart_uploads(client, BUCKET, PREFIX, CUTOFF),
    ).rejects.toThrow('Storage listing was truncated without a marker to continue from');
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('leaves an upload alone when its part listing is truncated without a marker', async () => {
    const { client, send } = client_with((name) => {
      if (name === 'ListMultipartUploadsCommand') {
        return { Uploads: [{ Key: `${PREFIX}a`, UploadId: 'u1', Initiated: OLD }] };
      }
      // The first part page is old; the parts that were not listed may be recent.
      return { Parts: [{ PartNumber: 1, LastModified: OLD }], IsTruncated: true };
    });

    await expect(
      abort_incomplete_multipart_uploads(client, BUCKET, PREFIX, CUTOFF),
    ).rejects.toThrow(/truncated without a marker/);
    expect(names_sent(send)).not.toContain('AbortMultipartUploadCommand');
  });

  it('follows the part marker and still aborts an upload whose every part is old', async () => {
    let part_pages = 0;
    const { client, send } = client_with((name) => {
      if (name === 'ListMultipartUploadsCommand') {
        return { Uploads: [{ Key: `${PREFIX}a`, UploadId: 'u1', Initiated: OLD }] };
      }
      if (name === 'ListPartsCommand') {
        part_pages += 1;
        return part_pages === 1
          ? { Parts: [{ LastModified: OLD }], IsTruncated: true, NextPartNumberMarker: '1' }
          : { Parts: [{ LastModified: OLD }], IsTruncated: false };
      }
      return {};
    });

    const swept = await abort_incomplete_multipart_uploads(client, BUCKET, PREFIX, CUTOFF);

    expect(swept.aborted).toBe(1);
    expect(names_sent(send)).toEqual([
      'ListMultipartUploadsCommand',
      'ListPartsCommand',
      'ListPartsCommand',
      'AbortMultipartUploadCommand',
    ]);
  });
});
