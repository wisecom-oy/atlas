import { createHash, type Hash } from 'node:crypto';
import type { ObjectStorage, ObjectStorageEtagResult, StorageKeyPage } from '@wisecom/atlas-types';
import { is_absent_object_error } from '@/services/shared/error-classification/absent-object';

/** One listing the read made, with a digest of the keys and ETags it returned. */
interface RecordedListing {
  readonly prefix: string;
  readonly limit: number | undefined;
  readonly digest: string;
}

/**
 * The storage a reference read goes through when it holds no lease. It refuses every write, stops
 * before the next request once the caller cancels, and can tell afterwards whether anything it
 * listed has changed since (issue #1150).
 *
 * The check covers whatever the read lists, so a reference source added later is covered without
 * being named here. Listings are kept as digests, never as keys.
 */
export class ReferenceReadStorage implements ObjectStorage {
  private readonly _listings: RecordedListing[] = [];
  private readonly _absent_keys = new Set<string>();

  constructor(
    private readonly _source: ObjectStorage,
    private readonly _is_interrupted: () => boolean,
  ) {}

  /** Reads an object, noting one that is absent. */
  get(key: string): Promise<Buffer> {
    return this.note_absence(key, () => this._source.get(key));
  }

  /** Reads an object with its ETag, noting one that is absent. */
  get_with_etag(key: string): Promise<ObjectStorageEtagResult> {
    return this.note_absence(key, () => this._source.get_with_etag(key));
  }

  /** Whether the key exists. */
  async exists(key: string): Promise<boolean> {
    this.assert_running();
    return this._source.exists(key);
  }

  /** Lists the keys under a prefix and records the listing for {@link has_changed}. */
  async list(prefix: string, limit?: number): Promise<string[]> {
    const keys: string[] = [];
    const digest = await this.digest_listing(prefix, limit, (key) => keys.push(key));
    this._listings.push({ prefix, limit, digest });
    return keys;
  }

  /**
   * Repeats every listing and reports whether any object under them was written or removed since
   * it was first listed. An object that was listed but could not be found counts as a change.
   *
   * When nothing changed, everything read in between belongs to one state of the bucket, the one it
   * was in when this check began. A backend without `list_key_pages` lists no ETags, so an object
   * rewritten under the same key goes unnoticed there; S3 storage always has them.
   */
  async has_changed(): Promise<boolean> {
    for (const { prefix, limit, digest } of this._listings) {
      let lists_absent_key = false;
      const current = await this.digest_listing(prefix, limit, (key) => {
        if (this._absent_keys.has(key)) lists_absent_key = true;
      });
      if (lists_absent_key || current !== digest) return true;
    }
    return false;
  }

  put = refuse;
  delete = refuse;
  delete_version = refuse;
  copy = refuse;
  begin_multipart_upload = refuse;
  abort_incomplete_uploads = refuse;
  validate_object_lock_policy = refuse;
  probe_immutability = refuse;
  // Reads the reference scans do not use. They would escape the change check, so they are refused.
  get_stream = refuse;
  list_versions = refuse;
  list_stale = refuse;

  private async digest_listing(
    prefix: string,
    limit: number | undefined,
    on_key: (key: string) => void,
  ): Promise<string> {
    const digest = createHash('sha256');
    for await (const page of this.key_pages(prefix, limit)) {
      this.assert_running();
      for (const { key, etag } of page.keys) {
        add_field(digest, key);
        add_field(digest, etag ?? '');
        on_key(key);
      }
    }
    return digest.digest('base64');
  }

  private async *key_pages(
    prefix: string,
    limit: number | undefined,
  ): AsyncGenerator<Pick<StorageKeyPage, 'keys'>> {
    this.assert_running();
    if (limit === undefined && this._source.list_key_pages !== undefined) {
      yield* this._source.list_key_pages(prefix);
      return;
    }
    yield { keys: (await this._source.list(prefix, limit)).map((key) => ({ key })) };
  }

  private async note_absence<T>(key: string, read: () => Promise<T>): Promise<T> {
    this.assert_running();
    try {
      return await read();
    } catch (err) {
      if (is_absent_object_error(err)) this._absent_keys.add(key);
      throw err;
    }
  }

  /** Ends the read by raising; the caller knows it cancelled, so the error is never shown. */
  private assert_running(): void {
    if (this._is_interrupted()) throw new Error('The reference read was cancelled');
  }
}

/** Length-prefixed, so no two sequences of fields feed the digest the same bytes. */
function add_field(digest: Hash, value: string): void {
  digest.update(`${value.length}:${value}`);
}

/** Every operation a reference read must never make. */
async function refuse(): Promise<never> {
  throw new Error('A reference read only gets and lists objects');
}
