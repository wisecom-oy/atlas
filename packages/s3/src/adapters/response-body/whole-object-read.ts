import {
  GetObjectCommand,
  type GetObjectCommandInput,
  type GetObjectCommandOutput,
  type S3Client,
} from '@aws-sdk/client-s3';

/** The bytes of an object and the ETag that came with them, each undefined when not sent. */
export interface WholeObject {
  readonly data: Buffer | undefined;
  readonly etag: string | undefined;
}

/**
 * Downloads an object into memory, reading the body inside the SDK's retry loop.
 *
 * `client.send` resolves at the headers, so a body that stalls or breaks off afterwards was past
 * every retry (issue #1236). Read here, it counts as a failed attempt of the same request: one
 * budget of `ATLAS_S3_MAX_ATTEMPTS`, one backoff, one storage request event.
 *
 * Every attempt is a new GET whose bytes and ETag come from one response, and nothing of a failed
 * attempt is kept. An object replaced between two attempts is therefore returned whole in its newer
 * version, never as a mix.
 */
export async function read_whole_object(
  client: S3Client,
  input: GetObjectCommandInput,
): Promise<WholeObject> {
  const command = new GetObjectCommand(input);
  command.middlewareStack.add(
    (next) =>
      async (args): ReturnType<typeof next> => {
        const result = await next(args);
        if (result.output) await buffer_body(result.output);
        return result;
      },
    { step: 'deserialize', priority: 'high', name: 'atlasWholeObjectRead' },
  );
  const response = await client.send(command);
  const bytes = await response.Body?.transformToByteArray();
  return { data: bytes && as_buffer(bytes), etag: response.ETag };
}

/** Reads the body to its end and leaves the bytes in its place. */
async function buffer_body(output: GetObjectCommandOutput): Promise<void> {
  const bytes = await output.Body?.transformToByteArray();
  if (bytes === undefined) return;
  output.Body = {
    transformToByteArray: () => Promise.resolve(bytes),
  } as NonNullable<GetObjectCommandOutput['Body']>;
}

/** Views a body's bytes as a Buffer. `Buffer.from(bytes)` would copy an object of any size again. */
function as_buffer(bytes: Uint8Array): Buffer {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}
