import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { S3Client } from '@aws-sdk/client-s3';
import { classify_stored_read_failure } from '@wisecom/atlas-core/services/shared/stored-objects/stored-read-failure';
import { StorageUnavailableError, UnreadableContentError } from '@wisecom/atlas-types';
import type { BucketCache } from '@/adapters/bucket-management/bucket-cache';
import { create_s3_client } from '@/adapters/client/s3-client.factory';
import { S3ObjectStorage } from '@/adapters/s3-object-storage.adapter';

// Issue #1209: an export goes on past a damaged object and ends on a storage failure, so it depends
// on what the real SDK raises for each. Loopback HTTP only; nothing leaves the machine.

const BODY = Buffer.alloc(256 * 1024, 7);
/** A CRC-32 that is not the one of `BODY`, as S3 returns it for an object stored with a checksum. */
const WRONG_CHECKSUM = { 'x-amz-checksum-crc32': 'AAAAAA==' };

/** What the endpoint does with a read, by object key. */
const ANSWERS: Record<string, (res: ServerResponse) => void> = {
  missing: (res) => answer_error(res, 404, 'NoSuchKey'),
  refused: (res) => answer_error(res, 403, 'AccessDenied'),
  failing: (res) => answer_error(res, 500, 'InternalError'),
  altered: (res) => {
    res.writeHead(200, { 'content-length': BODY.length, ...WRONG_CHECKSUM });
    res.end(BODY);
  },
  dropped: (res) => {
    res.writeHead(200, { 'content-length': BODY.length * 2 });
    res.write(BODY, () => res.destroy());
  },
  'dropped-with-checksum': (res) => {
    res.writeHead(200, { 'content-length': BODY.length * 2, ...WRONG_CHECKSUM });
    res.write(BODY, () => res.destroy());
  },
  stalled: (res) => {
    res.writeHead(200, { 'content-length': BODY.length * 2 });
    res.write(BODY);
  },
};

let server: Server;
let client: S3Client;
let storage: S3ObjectStorage;

beforeAll(async () => {
  server = createServer((req, res) => {
    req.resume();
    const key = new URL(req.url ?? '', 'http://localhost').pathname.split('/')[2] ?? '';
    ANSWERS[key]?.(res);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  client = create_s3_client({
    s3_endpoint: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    s3_region: 'us-east-1',
    s3_access_key: '<redacted>',
    s3_secret_key: '<redacted>',
    s3_transport: { connection_timeout_ms: 1_000, idle_timeout_ms: 300, max_attempts: 2 },
  });
  storage = new S3ObjectStorage(client, 'atlas-test', {} as BucketCache);
});

afterAll(async () => {
  client.destroy();
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

function answer_error(res: ServerResponse, status: number, code: string): void {
  res.writeHead(status, { 'content-type': 'application/xml' });
  res.end(`<Error><Code>${code}</Code><Message>${code}</Message></Error>`);
}

async function read_streamed(key: string): Promise<void> {
  for await (const _chunk of await storage.get_stream(key)) continue;
}

describe.each([
  ['buffered', (key: string): Promise<unknown> => storage.get(key)],
  ['streamed', read_streamed],
])('a failed %s read', (_path, read) => {
  /** What the read rejects with, sorted as an export sorts it. */
  const classified_failure = async (key: string): Promise<unknown> =>
    read(key).then(() => undefined, classify_stored_read_failure);

  it.each(['missing', 'altered'])('names an object that is %s as damage', async (key) => {
    expect(await classified_failure(key)).toBeInstanceOf(UnreadableContentError);
  });

  it.each(['dropped', 'dropped-with-checksum', 'stalled'])(
    'names a connection that is %s after the headers as unavailable storage',
    async (key) => {
      expect(await classified_failure(key)).toBeInstanceOf(StorageUnavailableError);
    },
  );

  it.each([
    ['refused', 'AccessDenied', 403],
    ['failing', 'InternalError', 500],
  ])('keeps the S3 error of a read that is %s', async (key, name, status) => {
    expect(await classified_failure(key)).toMatchObject({
      name,
      $metadata: { httpStatusCode: status },
    });
  });
});
