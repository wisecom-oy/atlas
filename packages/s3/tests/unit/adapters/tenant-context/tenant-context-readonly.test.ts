import { BucketCache } from '@/adapters/bucket-management/bucket-cache';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { DefaultTenantContextFactory } from '@/adapters/tenant-context/tenant-context.factory';
import { ConfiguredBucketNameResolver } from '@/adapters/bucket-management/configured-bucket-name-resolver';
import { EnvelopeKeyService } from '@wisecom/atlas-core';
import type { AtlasConfig } from '@wisecom/atlas-core';
import { NotFoundError, WrongPassphraseError } from '@wisecom/atlas-types';

const DERIVED = new ConfiguredBucketNameResolver(undefined);

// Regression tests for issue #93: browsing a tenant must not provision it.
// A read-only context issues no CreateBucket and no PutObject, so a mistyped
// -t leaves no bucket and no key material behind, and read-only credentials
// need neither s3:CreateBucket nor write access to _meta/.

const TENANT_ID = '11111111-2222-3333-4444-555555555555';
const CONFIG = { encryption_passphrase: 'unit-test-passphrase-long' } as AtlasConfig;

interface CommandLike {
  input: { Key?: string; Bucket?: string };
}

function make_s3(objects: Map<string, Buffer>) {
  const send = vi.fn(async (cmd: CommandLike) => {
    const name = cmd.constructor.name;
    const key = cmd.input.Key ?? '';

    if (name === 'ListObjectsV2Command') return { Contents: [] };
    if (name === 'GetObjectCommand') {
      const data = objects.get(key);
      if (!data) {
        throw Object.assign(new Error('NoSuchKey'), {
          name: 'NoSuchKey',
          $metadata: { httpStatusCode: 404 },
        });
      }
      return { Body: { transformToByteArray: async () => new Uint8Array(data) } };
    }
    throw new Error(`Unexpected command in read-only path: ${name}`);
  });

  return { send };
}

async function stored_dek(): Promise<{ objects: Map<string, Buffer>; plaintext: Buffer }> {
  const key_service = new EnvelopeKeyService(CONFIG.encryption_passphrase);
  const dek = key_service.generate_dek();
  const objects = new Map([['_meta/dek.enc', await key_service.wrap_dek(dek, TENANT_ID)]]);
  key_service.destroy();
  return { objects, plaintext: dek };
}

describe('read-only tenant context (issue #93)', () => {
  let buckets: BucketCache;
  beforeEach(() => {
    buckets = new BucketCache();
  });

  it('loads an existing tenant without CreateBucket, HeadBucket, or PutObject', async () => {
    const { objects } = await stored_dek();
    const s3 = make_s3(objects);
    const ctx = await new DefaultTenantContextFactory(
      s3 as never,
      CONFIG,
      buckets,
      DERIVED,
    ).create_readonly(TENANT_ID);

    const commands = s3.send.mock.calls.map(([cmd]) => cmd.constructor.name);
    expect(commands).toEqual(['GetObjectCommand']);
    ctx.destroy();
  });

  it('decrypts data encrypted with the tenant DEK', async () => {
    const { objects } = await stored_dek();
    const factory = new DefaultTenantContextFactory(
      make_s3(objects) as never,
      CONFIG,
      buckets,
      DERIVED,
    );
    const ctx = await factory.create_readonly(TENANT_ID);

    expect(
      ctx
        .decrypt(
          ctx.encrypt(Buffer.from('payload'), 'onedrive/data/owner-1/blob'),
          'onedrive/data/owner-1/blob',
        )
        .toString(),
    ).toBe('payload');
    ctx.destroy();
  });

  it('reports a typed absence instead of generating a DEK', async () => {
    const s3 = make_s3(new Map());
    const factory = new DefaultTenantContextFactory(s3 as never, CONFIG, buckets, DERIVED);

    const error = await factory.create_readonly(TENANT_ID).catch((cause: unknown) => cause);

    expect(error).toBeInstanceOf(NotFoundError);
    expect((error as NotFoundError).code).toBe('ATLAS_NOT_FOUND');
    expect((error as Error).message).toBe(`No backups found for tenant ${TENANT_ID}`);
    // The listings look for backups whose key was lost (issue #1216). They write nothing.
    const [first, ...rest] = s3.send.mock.calls.map(([cmd]) => cmd.constructor.name);
    expect(first).toBe('GetObjectCommand');
    expect(new Set(rest)).toEqual(new Set(['ListObjectsV2Command']));
  });

  it('reports that no backups exist when the bucket itself is absent', async () => {
    const s3 = {
      send: vi.fn(async () => {
        throw Object.assign(new Error('NoSuchBucket'), {
          name: 'NoSuchBucket',
          $metadata: { httpStatusCode: 404 },
        });
      }),
    };
    const factory = new DefaultTenantContextFactory(s3 as never, CONFIG, buckets, DERIVED);

    await expect(factory.create_readonly(TENANT_ID)).rejects.toThrow(
      `No backups found for tenant ${TENANT_ID}`,
    );
  });

  it('uses one GET and preserves WrongPassphraseError for an existing wrapper', async () => {
    const { objects } = await stored_dek();
    const s3 = make_s3(objects);
    const wrong_config = {
      ...CONFIG,
      encryption_passphrase: 'different-passphrase-long',
    } as AtlasConfig;
    const factory = new DefaultTenantContextFactory(s3 as never, wrong_config, buckets, DERIVED);

    const error = await factory.create_readonly(TENANT_ID).catch((cause: unknown) => cause);

    expect(error).toBeInstanceOf(WrongPassphraseError);
    expect((error as WrongPassphraseError).code).toBe('ATLAS_WRONG_PASSPHRASE');
    const commands = s3.send.mock.calls.map(([cmd]) => cmd.constructor.name);
    expect(commands).toEqual(['GetObjectCommand']);
  });

  it('surfaces a credential failure as itself, not as "no backups"', async () => {
    const s3 = {
      send: vi.fn(async () => {
        throw Object.assign(new Error('The request signature we calculated does not match'), {
          name: 'SignatureDoesNotMatch',
          $metadata: { httpStatusCode: 403 },
        });
      }),
    };
    const factory = new DefaultTenantContextFactory(s3 as never, CONFIG, buckets, DERIVED);

    await expect(factory.create_readonly(TENANT_ID)).rejects.toThrow('signature');
  });
});

describe('storage-only tenant context (issue #601)', () => {
  const command_names = (send: ReturnType<typeof vi.fn>): string[] =>
    send.mock.calls.map(([cmd]) => (cmd as object).constructor.name);

  it('opens an existing bucket with one HeadBucket and creates nothing', async () => {
    const send = vi.fn(async () => ({}));
    const factory = new DefaultTenantContextFactory(
      { send } as never,
      CONFIG,
      new BucketCache(),
      DERIVED,
    );

    const ctx = await factory.create_storage_only(TENANT_ID);

    expect(ctx.tenant_id).toBe(TENANT_ID);
    expect(command_names(send)).toEqual(['HeadBucketCommand']);
  });

  it('reports that no backups exist instead of creating a missing bucket', async () => {
    const send = vi.fn(async () => {
      throw Object.assign(new Error('NotFound'), { name: 'NotFound' });
    });
    const factory = new DefaultTenantContextFactory(
      { send } as never,
      CONFIG,
      new BucketCache(),
      DERIVED,
    );

    await expect(factory.create_storage_only(TENANT_ID)).rejects.toBeInstanceOf(NotFoundError);
    expect(command_names(send)).toEqual(['HeadBucketCommand']);
  });
});
