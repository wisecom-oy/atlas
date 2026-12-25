import type { CipherGCM, DecipherGCM, Hmac } from 'node:crypto';

import type { ObjectStorage } from '@/ports/storage/object-storage.port';

/** Tenant-scoped object storage accessor. */
export interface TenantStorageContext {
  readonly tenant_id: string;
  readonly storage: ObjectStorage;
}

/**
 * Tenant-scoped encryption and decryption.
 *
 * Every method takes the key the object lives under, because one DEK covers the whole tenant and
 * the ciphertext is bound to its scope: an object moved to another key stops decrypting instead of
 * authenticating in its place (issue #350). The key is required rather than optional, since an
 * optional binding is one a call site forgets and the protection then disappears silently.
 */
export interface TenantCryptoContext {
  /** Encrypts plaintext for the object that will live at `storage_key`. */
  encrypt(data: Buffer, storage_key: string): Buffer;

  /** Decrypts the object read from `storage_key`. */
  decrypt(data: Buffer, storage_key: string): Buffer;

  /**
   * Creates a streaming AES-256-GCM cipher, its IV, and the envelope header to write ahead of it.
   *
   * `scope_key` is a key in the directory the finished object belongs to, which for a staged
   * large-file upload is its content-addressed key rather than the staging key.
   */
  create_cipher(scope_key: string): { cipher: CipherGCM; iv: Buffer; header: Buffer };

  /**
   * Creates a streaming AES-256-GCM decipher for the given IV and auth tag.
   *
   * `header` is the envelope header found ahead of the IV, absent for an object written before the
   * binding existed.
   */
  create_decipher(iv: Buffer, auth_tag: Buffer, scope_key: string, header?: Buffer): DecipherGCM;

  /**
   * Starts the keyed hash that names a plaintext object in storage: HMAC-SHA256 under a key
   * derived from the tenant's data key (issue #446). A bucket reader without the key cannot test
   * a guessed plaintext against a stored name.
   *
   * Feed the plaintext through `update()` and read `digest('hex')`. Every call returns a fresh
   * hash over the same key, so the same plaintext always yields the same name.
   */
  create_content_hmac(): Hmac;
}

/** Bundles tenant-scoped storage and encryption for a single tenant. */
export interface TenantContext extends TenantStorageContext, TenantCryptoContext {
  /**
   * Zeros the passphrase buffer the context derived its KEK from. Call when the context is no
   * longer needed.
   *
   * The DEK itself is left to garbage collection, and the passphrase also survives as an
   * immutable string in the process configuration, so this is hygiene rather than a guarantee
   * that no key material is left in memory.
   */
  destroy(): void;
}

/** Factory that initializes per-tenant infrastructure (bucket, DEK) on demand. */
export interface TenantContextFactory {
  /**
   * Opens a tenant for writing. Creates the bucket and the DEK of a tenant that has neither.
   * Rejects with `DataKeyMissingError`, having written nothing, when the bucket holds backups but
   * no DEK: a new one would open none of them.
   */
  create(tenant_id: string): Promise<TenantContext>;

  /**
   * Loads an existing tenant context without provisioning anything: no
   * CreateBucket, no DEK generation. Read-only paths (catalog listings, stats,
   * identity registry dumps) MUST use this so a mistyped tenant id cannot
   * leave a bucket and key material behind, and so read-only credentials need
   * neither `s3:CreateBucket` nor write access to `_meta/`.
   * Rejects with `NotFoundError` when the tenant has no stored DEK, and with its subclass
   * `DataKeyMissingError` when the bucket holds backups all the same.
   */
  create_readonly(tenant_id: string): Promise<TenantContext>;

  /**
   * Opens an existing tenant bucket as raw storage only (no DEK load), without creating it.
   * Use for operations that delete or list ciphertext by key without decrypting,
   * e.g. `atlas delete --purge` when `_meta/dek.enc` is missing or unreadable.
   * Rejects with `NotFoundError` when the tenant has no bucket.
   */
  create_storage_only(tenant_id: string): Promise<TenantStorageContext>;
}
