import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { BucketCache } from '@/adapters/bucket-management/bucket-cache';
import { ConfiguredBucketNameResolver } from '@/adapters/bucket-management/configured-bucket-name-resolver';
import { DefaultTenantContextFactory } from '@/adapters/tenant-context/tenant-context.factory';
import { remember_conditional_writes_enforced } from '../conditional-writes/conditional-write-verdict';
import { EnvelopeKeyService } from '@wisecom/atlas-core';
import type { AtlasConfig } from '@wisecom/atlas-core';
import { WrongPassphraseError } from '@wisecom/atlas-types';

/**
 * Issue #1072: the factory builds a key service holding a copy of the passphrase, and only a
 * returned context can destroy it later. Every path that throws after building it must zero it.
 */

const DERIVED = new ConfiguredBucketNameResolver(undefined);
const TENANT_ID = 'tenant-cleanup';
const BUCKET = `atlas-${TENANT_ID}`;
const CONFIG = { encryption_passphrase: 'unit-test-passphrase-long' } as AtlasConfig;
const OTHER_CONFIG = { encryption_passphrase: 'different-passphrase-long' } as AtlasConfig;

interface CommandLike {
  input: { Key?: string; Body?: Buffer };
}

const not_found = (): Error =>
  Object.assign(new Error('NotFound'), { name: 'NotFound', $metadata: { httpStatusCode: 404 } });

/** In-memory S3 holding `objects`; `fail_puts` answers every PutObject with a 500. */
function make_s3(objects: Map<string, Buffer>, fail_puts = false) {
  const send = vi.fn(async (cmd: CommandLike) => {
    const name = cmd.constructor.name;
    const key = cmd.input.Key ?? '';
    if (name === 'HeadBucketCommand') return {};
    if (name === 'ListObjectsV2Command') return { Contents: [] };
    if (name === 'HeadObjectCommand') {
      if (!objects.has(key)) throw not_found();
      return {};
    }
    if (name === 'GetObjectCommand') {
      const data = objects.get(key);
      if (!data) throw not_found();
      return { Body: { transformToByteArray: async () => new Uint8Array(data) } };
    }
    if (name === 'PutObjectCommand') {
      if (fail_puts) {
        throw Object.assign(new Error('InternalError'), {
          name: 'InternalError',
          $metadata: { httpStatusCode: 500 },
        });
      }
      objects.set(key, Buffer.from(cmd.input.Body ?? Buffer.alloc(0)));
      return {};
    }
    throw new Error(`Unexpected command in fake S3: ${name}`);
  });
  return { send };
}

async function objects_with_dek(): Promise<Map<string, Buffer>> {
  const key_service = new EnvelopeKeyService(CONFIG.encryption_passphrase);
  const wrapped = await key_service.wrap_dek(key_service.generate_dek(), TENANT_ID);
  key_service.destroy();
  return new Map([['_meta/dek.enc', wrapped]]);
}

describe('tenant context factory key service cleanup (issue #1072)', () => {
  let buckets: BucketCache;
  let destroy: ReturnType<typeof vi.spyOn>;

  beforeEach(async () => {
    buckets = new BucketCache();
    await remember_conditional_writes_enforced(buckets, BUCKET);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  function factory_for(s3: { send: ReturnType<typeof vi.fn> }, config: AtlasConfig) {
    const factory = new DefaultTenantContextFactory(s3 as never, config, buckets, DERIVED);
    destroy = vi.spyOn(EnvelopeKeyService.prototype, 'destroy');
    return factory;
  }

  it('destroys the key service when create_readonly meets a wrong passphrase', async () => {
    const factory = factory_for(make_s3(await objects_with_dek()), OTHER_CONFIG);

    await expect(factory.create_readonly(TENANT_ID)).rejects.toBeInstanceOf(WrongPassphraseError);
    expect(destroy).toHaveBeenCalledTimes(1);
  });

  it('destroys the key service when create meets a wrong passphrase', async () => {
    const factory = factory_for(make_s3(await objects_with_dek()), OTHER_CONFIG);

    await expect(factory.create(TENANT_ID)).rejects.toBeInstanceOf(WrongPassphraseError);
    expect(destroy).toHaveBeenCalledTimes(1);
  });

  it('destroys the key service when the create-only key write fails', async () => {
    const factory = factory_for(make_s3(new Map(), true), CONFIG);

    await expect(factory.create(TENANT_ID)).rejects.toThrow('InternalError');
    expect(destroy).toHaveBeenCalledTimes(1);
  });

  it('hands a live key service to the context on success', async () => {
    const factory = factory_for(make_s3(await objects_with_dek()), CONFIG);

    const ctx = await factory.create(TENANT_ID);
    const readonly_ctx = await factory.create_readonly(TENANT_ID);

    expect(destroy).not.toHaveBeenCalled();
    const blob = ctx.encrypt(Buffer.from('payload'), 'onedrive/data/owner-1/blob');
    expect(readonly_ctx.decrypt(blob, 'onedrive/data/owner-1/blob').toString()).toBe('payload');
    ctx.destroy();
    readonly_ctx.destroy();
    expect(destroy).toHaveBeenCalledTimes(2);
  });
});
