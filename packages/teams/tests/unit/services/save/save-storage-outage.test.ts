import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  StorageUnavailableError,
  UnreadableContentError,
  UnsupportedFormatVersionError,
} from '@wisecom/atlas-types';
import { message_ref, put_blob, put_message, TEAM } from './save-harness';
import {
  SNAPSHOT,
  TENANT,
  build_service,
  channel_shard,
  collecting_writable,
  fixture,
  store,
} from './save-service-harness';

/** Issue #1139: a storage failure ends the export; only damaged content is reported per item. */

const OUTAGE = new StorageUnavailableError('S3 GetObject got no answer after 3 attempt(s)', 3);

let directory: string;
let output_path: string;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'atlas-teams-save-'));
  output_path = join(directory, 'teams.zip');
});

afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

type Fixture = ReturnType<typeof fixture>;

/** Makes every read of `key` fail with `error`, and counts all reads of `objects`. */
function fail_read(objects: Map<string, unknown>, key: string, error: Error): { reads: number } {
  const count = { reads: 0 };
  const read = objects.get.bind(objects);
  objects.get = (wanted: string) => {
    count.reads++;
    if (wanted === key) throw error;
    return read(wanted);
  };
  return count;
}

/** The fixture snapshot with one reply under General's first message. */
function fixture_with_reply(): Fixture {
  const built = fixture();
  const reply = put_message(built.bucket, store, 'reply-1', { id: 'reply-1' });
  const general = built.shards.get('shard/channel-1');
  if (general?.threads['root-1'] === undefined) throw new Error('fixture lacks root-1');
  built.shards.set(
    'shard/channel-1',
    channel_shard('channel-1', 'General', {
      ...general.threads,
      'root-1': { ...general.threads['root-1'], replies: { 'reply-1': message_ref(reply) } },
    }),
  );
  return built;
}

function save(built: Fixture) {
  return build_service(built.index, built.shards, built.bucket).save_snapshot(TENANT, TEAM, {
    snapshot_id: SNAPSHOT,
    output_path,
  });
}

describe('TeamsSaveService when storage stops answering', () => {
  it.each([
    ['channel shard', 'shards', 'shard/channel-2'],
    ['message', 'bucket', 'root-3'],
    ['reply', 'bucket', 'reply-1'],
    ['hosted file', 'bucket', 'img-1'],
  ] as const)('rejects on a %s and leaves no archive', async (_label, objects, key) => {
    const built = fixture_with_reply();
    fail_read(built[objects], key, OUTAGE);

    await expect(save(built)).rejects.toBe(OUTAGE);

    expect(await readdir(directory)).toEqual([]);
  });

  it('stops at the first failed read', async () => {
    const built = fixture();
    const count = fail_read(built.bucket, 'root-1', OUTAGE);

    await expect(save(built)).rejects.toBe(OUTAGE);

    expect(count.reads).toBe(1);
  });

  it('keeps the archive an earlier save left at the output path', async () => {
    await writeFile(output_path, 'earlier archive');
    const built = fixture();
    fail_read(built.bucket, 'root-3', OUTAGE);

    await expect(save(built)).rejects.toBe(OUTAGE);

    expect(await readdir(directory)).toEqual(['teams.zip']);
    expect(await readFile(output_path, 'utf8')).toBe('earlier archive');
  });

  it('destroys the stream of a caller who streams the archive', async () => {
    const built = fixture();
    fail_read(built.bucket, 'root-3', OUTAGE);
    const { stream } = collecting_writable();
    stream.on('error', () => undefined);

    await expect(
      build_service(built.index, built.shards, built.bucket).save_snapshot(TENANT, TEAM, {
        snapshot_id: SNAPSHOT,
        output: stream,
      }),
    ).rejects.toBe(OUTAGE);

    expect(stream.destroyed).toBe(true);
  });

  it('rejects when storage refuses the read', async () => {
    const refused = Object.assign(new Error('Access Denied'), {
      name: 'AccessDenied',
      $metadata: { httpStatusCode: 403 },
    });
    const built = fixture();
    fail_read(built.bucket, 'root-3', refused);

    await expect(save(built)).rejects.toBe(refused);
  });
});

describe('TeamsSaveService with damaged content', () => {
  it.each([
    ['does not decrypt', (): Buffer => Buffer.alloc(64)],
    ['fails its checksum', (): Buffer => store.encrypt(Buffer.from('{"id":"other"}'))],
  ])('reports a message that %s and saves the rest', async (_label, damaged) => {
    const built = fixture();
    built.bucket.set('root-3', damaged());

    const result = await save(built);

    expect(result.errors).toEqual([expect.stringContaining('message root-3')]);
    expect(result.messages_saved).toBe(2);
    expect(await readdir(directory)).toEqual(['teams.zip']);
  });

  it.each(['not json', '["a list"]'])(
    'reports a message stored as %s and saves the rest',
    async (text) => {
      const built = fixture();
      const thread = { root: message_ref(put_blob(built.bucket, store, 'bad', text)), replies: {} };
      built.shards.set(
        'shard/channel-2',
        channel_shard('channel-2', 'Random', { 'root-3': thread }),
      );

      const result = await save(built);

      expect(result.errors).toEqual([expect.stringContaining('message root-3')]);
      expect(result.channels_saved).toBe(2);
    },
  );

  it.each([
    ['damaged', new UnreadableContentError('the shard is corrupt')],
    ['written by a newer Atlas', new UnsupportedFormatVersionError('upgrade Atlas')],
  ])('reports a channel whose shard is %s and saves the rest', async (_label, error) => {
    const built = fixture();
    fail_read(built.shards, 'shard/channel-2', error);

    const result = await save(built);

    expect(result.errors).toEqual([expect.stringContaining(error.message)]);
    expect(result.channels_saved).toBe(1);
  });
});
