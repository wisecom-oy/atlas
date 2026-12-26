import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import type { S3Client } from '@aws-sdk/client-s3';
import type { S3TransportSettings } from '@wisecom/atlas-core';
import type { BucketCache } from '@/adapters/bucket-management/bucket-cache';
import { create_s3_client } from '@/adapters/client/s3-client.factory';
import { S3ObjectStorage } from '@/adapters/s3-object-storage.adapter';

/** Answers one request. `request_number` counts from 1 over the life of the server. */
export type ScriptedAnswer = (
  res: ServerResponse,
  request_number: number,
  req: IncomingMessage,
) => void;

export interface ScriptedS3 {
  readonly client: S3Client;
  readonly storage: S3ObjectStorage;
  /** The connections opened so far, closed ones included. */
  readonly sockets: readonly Socket[];
  readonly requests: () => number;
  readonly close: () => Promise<void>;
}

/** The idle timeout of the tests that wait for it for real. */
export const SHORT_IDLE_MS = 400;

export const SHORT_TRANSPORT: S3TransportSettings = {
  connection_timeout_ms: 5_000,
  idle_timeout_ms: SHORT_IDLE_MS,
  max_attempts: 2,
};

/** A loopback listener that answers as scripted, behind the client Atlas builds. */
export async function start_scripted_s3(
  answer: ScriptedAnswer,
  s3_transport: S3TransportSettings = SHORT_TRANSPORT,
): Promise<ScriptedS3> {
  let requests = 0;
  const sockets: Socket[] = [];
  const server = createServer((req, res) => {
    req.resume();
    answer(res, ++requests, req);
  });
  server.on('connection', (socket) => sockets.push(socket));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const client = create_s3_client({
    s3_endpoint: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    s3_region: 'us-east-1',
    s3_access_key: '<redacted>',
    s3_secret_key: '<redacted>',
    s3_transport,
  });
  return {
    client,
    storage: new S3ObjectStorage(client, 'atlas-test', {} as BucketCache),
    sockets,
    requests: () => requests,
    close: async () => {
      client.destroy();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

/** Sends headers for 1,000 bytes and the first 10 of them, then nothing more. */
export function stall_after_ten_bytes(res: ServerResponse): void {
  res.writeHead(200, { 'content-length': '1000', etag: '"stalled"' });
  res.write('x'.repeat(10));
}

/** Sends the same start, then breaks the connection. */
export function drop_after_ten_bytes(res: ServerResponse): void {
  res.writeHead(200, { 'content-length': '1000', etag: '"dropped"' });
  res.write('x'.repeat(10), () => setTimeout(() => res.destroy(), 20));
}

/** Sends a whole object. */
export function send_object(res: ServerResponse, body: string | Buffer, etag = 'whole'): void {
  res.writeHead(200, { 'content-length': Buffer.byteLength(body), etag: `"${etag}"` });
  res.end(body);
}

/** Sends `chunks` bytes, one every `interval_ms`. */
export function drip_object(res: ServerResponse, chunks: number, interval_ms: number): void {
  res.writeHead(200, { 'content-length': String(chunks), etag: '"slow"' });
  let sent = 0;
  const timer = setInterval(() => {
    res.write('x');
    if (++sent < chunks) return;
    clearInterval(timer);
    res.end();
  }, interval_ms);
  res.on('close', () => clearInterval(timer));
}
