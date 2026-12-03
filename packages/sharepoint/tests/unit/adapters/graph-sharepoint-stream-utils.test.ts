import { Readable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { as_buffer_iterable } from '@/adapters/graph-sharepoint-stream-utils';

async function drain(stream: AsyncIterable<Buffer | Uint8Array>): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks);
}

describe('as_buffer_iterable', () => {
  it('passes a Node stream through unchanged', () => {
    const stream = Readable.from([Buffer.from('a')]);

    expect(as_buffer_iterable(stream)).toBe(stream);
  });

  it('wraps a web stream so it yields its bytes as an async iterable', async () => {
    const web = new Response(Buffer.from('version-bytes')).body!;

    const iterable = as_buffer_iterable(web as unknown as NodeJS.ReadableStream);

    expect(iterable).toBeInstanceOf(Readable);
    expect(await drain(iterable)).toEqual(Buffer.from('version-bytes'));
  });
});
