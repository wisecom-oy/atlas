import { createHash } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  StorageUnavailableError,
  type AttachmentEntry,
  type ManifestEntry,
} from '@wisecom/atlas-types';
import {
  in_memory_tenant_context,
  type InMemoryTenantContext,
} from '@wisecom/atlas-types/testing/tenant-context/in-memory-tenant-context';
import { read_zip_entries } from '@wisecom/atlas-types/testing/zip-entry-reader';
import { save_entries_to_archive } from '@/services/save/save-entry-processor';
import { NoopTransferProgressReporter } from '@/services/shared/noop-transfer-progress-reporter';

vi.mock('@wisecom/atlas-core/utils/logger', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/** Issue #1209: a storage failure ends the export; only damaged content is reported per item. */

const UNREACHABLE = new StorageUnavailableError('S3 GetObject got no answer after 3 attempt(s)', 3);
const LEGACY_MESSAGE = JSON.stringify({ subject: 'json', body: { content: 'text' } });

let directory: string;
let output_path: string;
let bucket: InMemoryTenantContext;
let reads: string[];
let failures: Map<string, Error>;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'atlas-outlook-outage-'));
  output_path = join(directory, 'export.zip');
  bucket = in_memory_tenant_context();
  reads = [];
  failures = new Map();
  const read = bucket.ctx.storage.get.bind(bucket.ctx.storage);
  vi.spyOn(bucket.ctx.storage, 'get').mockImplementation(async (key) => {
    reads.push(key);
    const failure = failures.get(key);
    if (failure !== undefined) throw failure;
    return read(key);
  });
});

afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

/** Stores `content` under `key` and returns the fields a manifest records about it. */
function stored(
  key: string,
  content: string,
): Pick<ManifestEntry, 'storage_key' | 'checksum' | 'size_bytes'> {
  const bytes = Buffer.from(content);
  bucket.set_raw(key, bucket.ctx.encrypt(bytes, key));
  const checksum = createHash('sha256').update(bytes).digest('hex');
  return { storage_key: key, checksum, size_bytes: bytes.length };
}

function mime_entry(id: string): ManifestEntry {
  return {
    object_id: id,
    subject: id,
    folder_id: 'inbox',
    payload_format: 'mime',
    ...stored(id, `Subject: ${id}\r\n\r\nbody`),
  };
}

/** A legacy Graph JSON message with two separately stored attachments. */
function json_entry(content = LEGACY_MESSAGE): ManifestEntry {
  const attachments = ['one', 'two'].map((name): AttachmentEntry => ({
    attachment_id: name,
    name: `${name}.txt`,
    content_type: 'text/plain',
    is_inline: false,
    ...stored(`attachment-${name}`, `content of ${name}`),
  }));
  return { object_id: 'json', folder_id: 'inbox', attachments, ...stored('json', content) };
}

function save(entries: ManifestEntry[], target: string | PassThrough = output_path) {
  return save_entries_to_archive(
    {
      ctx: bucket.ctx,
      snapshot_id: 'snap-1',
      target,
      output_path: typeof target === 'string' ? target : '',
      skip_integrity: false,
      folder_map: new Map([['inbox', 'Inbox']]),
      dashboard: new NoopTransferProgressReporter(),
      control: {},
    },
    new Map([['inbox', entries]]),
    () => false,
  );
}

/** The archive's entry names without the timestamp prefix. */
async function archived_names(): Promise<string[]> {
  const names = [...read_zip_entries(await readFile(output_path)).keys()];
  return names.map((name) => name.replace('Inbox/unknown_', ''));
}

describe('Outlook save when storage fails', () => {
  it.each([
    ['a MIME message', 'second'],
    ['a legacy JSON message', 'json'],
    ['an attachment of a legacy JSON message', 'attachment-two'],
  ])('rejects on %s, reads nothing more and leaves no archive', async (_label, key) => {
    const entries = [mime_entry('first'), mime_entry('second'), json_entry(), mime_entry('last')];
    failures.set(key, UNREACHABLE);

    await expect(save(entries)).rejects.toBe(UNREACHABLE);

    expect(reads.at(-1)).toBe(key);
    expect(await readdir(directory)).toEqual([]);
  });

  it.each(['json', 'attachment-one'])(
    'ends as unavailable when the connection drops while %s is read',
    async (key) => {
      const dropped = Object.assign(new Error('aborted'), { code: 'ECONNRESET' });
      failures.set(key, dropped);

      const failure = await save([json_entry()]).catch((err: unknown) => err);

      expect(failure).toBeInstanceOf(StorageUnavailableError);
      expect((failure as Error).cause).toBe(dropped);
      expect(await readdir(directory)).toEqual([]);
    },
  );

  it.each([
    ['AccessDenied', 403],
    ['InternalError', 500],
    ['SlowDown', 503],
  ])('rejects with the S3 error on %s (%i)', async (name, status) => {
    const answer = Object.assign(new Error(name), { name, $metadata: { httpStatusCode: status } });
    for (const key of ['json', 'attachment-one']) {
      failures = new Map([[key, answer]]);
      await expect(save([json_entry()])).rejects.toBe(answer);
    }
    expect(await readdir(directory)).toEqual([]);
  });

  it('keeps the archive an earlier save left at the output path', async () => {
    await writeFile(output_path, 'earlier archive');
    failures.set('second', UNREACHABLE);

    await expect(save([mime_entry('first'), mime_entry('second')])).rejects.toBe(UNREACHABLE);

    expect(await readdir(directory)).toEqual(['export.zip']);
    expect(await readFile(output_path, 'utf8')).toBe('earlier archive');
  });

  it('destroys the stream of a caller who streams the archive', async () => {
    failures.set('second', UNREACHABLE);
    const output = new PassThrough();
    output.on('error', () => undefined);
    output.resume();

    await expect(save([mime_entry('first'), mime_entry('second')], output)).rejects.toBe(
      UNREACHABLE,
    );

    expect(output.destroyed).toBe(true);
  });
});

/** Damages one stored object. */
type Damage = (key: string) => void;

const DAMAGE: ReadonlyArray<readonly [string, Damage]> = [
  ['is missing', (key): void => bucket.remove(key)],
  [
    'fails AES-GCM authentication',
    (key): void => bucket.set_raw(key, bucket.ctx.encrypt(Buffer.from('moved'), 'another key')),
  ],
  ['is cut short', (key): void => bucket.set_raw(key, Buffer.alloc(3))],
  [
    'does not match the checksum S3 holds for it',
    (key): void => {
      const reason = 'expected "AAAAAA==" but received "ULDqsQ=="';
      failures.set(
        key,
        new Error(`Checksum mismatch: ${reason} in response header "x-amz-checksum-crc32".`),
      );
    },
  ],
];

describe('Outlook save with damaged content', () => {
  it.each(DAMAGE)('reports a message that %s and saves the rest', async (_label, damage) => {
    const entries = [mime_entry('first'), mime_entry('second'), mime_entry('last')];
    damage('second');

    const result = await save(entries);

    expect(result.errors).toEqual([expect.stringMatching(/^second: /)]);
    expect(result.error_count).toBe(1);
    expect(await archived_names()).toEqual(['first.eml', 'last.eml']);
  });

  it.each(DAMAGE)('reports an attachment that %s and saves the rest', async (_label, damage) => {
    const entries = [json_entry(), mime_entry('last')];
    damage('attachment-one');

    const result = await save(entries);

    expect(result.errors).toEqual([]);
    expect(result.integrity_failures).toEqual(['message:json attachment:one']);
    expect(result.attachment_count).toBe(1);
    expect(await archived_names()).toEqual(['json.eml', 'last.eml']);
  });

  it.each([
    ['is not JSON', 'not json'],
    ['is JSON null', 'null'],
    ['is a JSON list', '["a list"]'],
    ['has recipients that are not a list', '{"subject":"json","toRecipients":7}'],
    ['has a subject that is not text', '{"subject":{"a":1}}'],
  ])('reports a stored message that %s and saves the rest', async (_label, content) => {
    const result = await save([json_entry(content), mime_entry('last')]);

    expect(result.errors).toEqual([expect.stringMatching(/^json: /)]);
    expect(await archived_names()).toEqual(['last.eml']);
  });

  it('still writes a message that does not match its checksum, and names it', async () => {
    const entries = [mime_entry('first'), mime_entry('second')];
    bucket.set_raw('second', bucket.ctx.encrypt(Buffer.from('replaced'), 'second'));

    const result = await save(entries);

    expect(result.errors).toEqual([]);
    expect(result.integrity_failures).toEqual(['message:second']);
    expect(await archived_names()).toEqual(['first.eml', 'second.eml']);
  });
});
