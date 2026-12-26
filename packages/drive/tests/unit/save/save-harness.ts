import { createHash, randomBytes } from 'node:crypto';
import { Readable } from 'node:stream';
import type { TenantContext, TenantContextFactory } from '@wisecom/atlas-types';
import { readable_summaries } from '@wisecom/atlas-types/testing/snapshot-manifests/readable-listing';
import { stub_encrypted_object_store } from '@wisecom/atlas-types/testing/tenant-context/stub-encrypted-object-store';
import type { DriveManifestEntry } from '@/drive-ports';
import type { DriveChainManifest } from '@/shared/snapshot-chain/manifest-chain';
import type { DriveSaveDeps } from '@/save/save-snapshot';

const CHUNK_BYTES = 64 * 1024;
/** Above the 4 MiB stream threshold. */
export const LARGE_BYTES = 5 * 1024 * 1024;

/** One stored file: its plaintext and the manifest entry that points at it. */
interface StoredFile {
  readonly plaintext: Buffer;
  readonly entry: DriveManifestEntry;
}

/** A save harness over an in-memory encrypted store that records every read. */
export interface SaveHarness {
  readonly deps: DriveSaveDeps<DriveChainManifest>;
  /** Adds a file with a correct manifest checksum, returning it. */
  add(file_id: string, size: number): StoredFile;
  /** Replaces the stored ciphertext of a file. */
  set_stored(file_id: string, stored: Buffer): void;
  /** Encrypts plaintext with the harness key, as the store would. */
  encrypt(plaintext: Buffer): Buffer;
  /** Ciphertext served from the nth (0-based) streamed read of a file, when it should differ. */
  override_read(file_id: string, read_index: number, stored: Buffer): void;
  /** Removes a file's object, so a read answers `NoSuchKey`. */
  remove_stored(file_id: string): void;
  /**
   * Fails the nth (0-based) read of a file with `error`: at once, or after `served_chunks` when the
   * read is streamed.
   */
  fail_read(file_id: string, read_index: number, error: Error, served_chunks?: number): void;
  /** Makes decryption of a file's object fail with `error`, as an unknown envelope version does. */
  fail_decryption(file_id: string, error: Error): void;
  /** For each read so far: the file, chunks served, and chunks the object holds. */
  readonly reads: Array<{ file_id: string; pulled: number; total: number }>;
}

/** A read that fails, and how many chunks it serves first. */
interface FailingRead {
  readonly error: Error;
  readonly served_chunks: number | undefined;
}

const sha256 = (buf: Buffer): string => createHash('sha256').update(buf).digest('hex');

/** Builds a harness whose snapshot holds whatever files `add` registers. */
export function make_save_harness(workload: 'onedrive' | 'sharepoint' = 'onedrive'): SaveHarness {
  const store = stub_encrypted_object_store();
  const stored = new Map<string, Buffer>();
  const overrides = new Map<string, Buffer>();
  const undecryptable = new Map<string, Error>();
  const failures = new Map<string, FailingRead>();
  const entries: DriveManifestEntry[] = [];
  const reads: SaveHarness['reads'] = [];
  const key_of = (file_id: string): string => `onedrive/data/owner-1/${file_id}`;
  const id_of = (key: string): string => key.slice(key.lastIndexOf('/') + 1);

  const open_read = (
    key: string,
  ): { read: SaveHarness['reads'][number]; body: Buffer; failure: FailingRead | undefined } => {
    const file_id = id_of(key);
    const nth = `${file_id}#${reads.filter((read) => read.file_id === file_id).length}`;
    const body = overrides.get(nth) ?? stored.get(key);
    const total = Math.ceil((body?.length ?? 0) / CHUNK_BYTES);
    const read = { file_id, pulled: 0, total };
    reads.push(read);
    if (body === undefined) throw no_such_key();
    return { read, body, failure: failures.get(nth) };
  };

  const refuse_failed_decryption = (key: string): void => {
    const error = undecryptable.get(id_of(key));
    if (error !== undefined) throw error;
  };

  const ctx = {
    tenant_id: 'tenant-test',
    storage: {
      get: async (key: string) => {
        const { read, body, failure } = open_read(key);
        if (failure !== undefined) throw failure.error;
        read.pulled = read.total;
        return Buffer.from(body);
      },
      get_stream: async (key: string) => {
        const { read, body, failure } = open_read(key);
        if (failure !== undefined && failure.served_chunks === undefined) throw failure.error;
        return counted_stream(body, read, failure);
      },
    },
    decrypt: (payload: Buffer, key: string) => {
      refuse_failed_decryption(key);
      return store.decrypt(payload);
    },
    create_decipher: (iv: Buffer, auth_tag: Buffer, key: string) => {
      refuse_failed_decryption(key);
      return store.create_decipher(iv, auth_tag);
    },
    destroy: () => undefined,
  } as unknown as TenantContext;

  const manifest: DriveChainManifest = {
    snapshot_id: 'snap-1',
    created_at: new Date('2026-03-01T00:00:00Z'),
    entries,
  };
  const deps: DriveSaveDeps<DriveChainManifest> = {
    workload,
    tenant_factory: { create_readonly: async () => ctx } as unknown as TenantContextFactory,
    manifests: {
      workload: workload === 'onedrive' ? 'OneDrive' : 'SharePoint',
      find_by_snapshot: async () => manifest,
      list_snapshot_summaries: async () => readable_summaries([]),
      read_manifest_at: async () => undefined,
    },
  };

  return {
    deps,
    reads,
    encrypt: (plaintext) => store.encrypt(plaintext),
    add(file_id, size) {
      const plaintext = randomBytes(size);
      stored.set(key_of(file_id), store.encrypt(plaintext));
      const entry = build_entry(file_id, key_of(file_id), size, sha256(plaintext));
      entries.push(entry);
      return { plaintext, entry };
    },
    remove_stored: (file_id) => stored.delete(key_of(file_id)),
    fail_decryption: (file_id, error) => undecryptable.set(file_id, error),
    fail_read: (file_id, read_index, error, served_chunks) =>
      failures.set(`${file_id}#${read_index}`, { error, served_chunks }),
    set_stored: (file_id, body) => stored.set(key_of(file_id), body),
    override_read: (file_id, read_index, body) => overrides.set(`${file_id}#${read_index}`, body),
  };
}

function build_entry(
  file_id: string,
  storage_key: string,
  size_bytes: number,
  checksum: string,
): DriveManifestEntry {
  return {
    file_id,
    drive_id: 'drive-1',
    file_name: `${file_id}.bin`,
    parent_path: '/Documents',
    size_bytes,
    storage_key,
    checksum,
    backup_at: '2026-03-01T00:00:00.000Z',
    change_type: 'created',
  } as DriveManifestEntry;
}

/** The error the S3 adapter raises for a missing object. */
function no_such_key(): Error {
  return Object.assign(new Error('The specified key does not exist.'), {
    name: 'NoSuchKey',
    $metadata: { httpStatusCode: 404 },
  });
}

/** Serves `body` in fixed chunks, recording how many have been pulled, until `failure` is due. */
function counted_stream(
  body: Buffer,
  read: SaveHarness['reads'][number],
  failure: FailingRead | undefined,
): Readable {
  async function* chunks(): AsyncGenerator<Buffer> {
    for (let offset = 0; offset < body.length; offset += CHUNK_BYTES) {
      if (failure?.served_chunks === read.pulled) throw failure.error;
      read.pulled++;
      yield body.subarray(offset, offset + CHUNK_BYTES);
    }
  }
  return Readable.from(chunks());
}
