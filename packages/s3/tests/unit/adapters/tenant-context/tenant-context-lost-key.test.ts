/**
 * Issue #1216: a bucket that holds backups but no `_meta/dek.enc` lost its data key. Creating a new
 * one would hide the loss behind a healthy run, so opening the tenant refuses and writes nothing.
 */
import { describe, expect, it } from 'vitest';
import type { AtlasConfig } from '@wisecom/atlas-core';
import { MANIFEST_ROOTS } from '@wisecom/atlas-core/services/deletion/shared/manifest-roots';
import { ExclusionOwnerLeases } from '@wisecom/atlas-core/services/lease/exclusion-owner-leases';
import { InProcessOwnerExclusion } from '@wisecom/atlas-core/services/lease/in-process-owner-exclusion';
import { DataKeyMissingError, NotFoundError } from '@wisecom/atlas-types';
import { BucketCache } from '@/adapters/bucket-management/bucket-cache';
import { ConfiguredBucketNameResolver } from '@/adapters/bucket-management/configured-bucket-name-resolver';
import { ConditionalWritePolicy } from '@/adapters/conditional-writes/conditional-write-policy';
import { DefaultTenantContextFactory } from '@/adapters/tenant-context/tenant-context.factory';
import {
  ENFORCING,
  IGNORING,
  fake_conditional_s3,
} from '../conditional-writes/fake-conditional-s3';

const CONFIG = { encryption_passphrase: 'unit-test-passphrase-long' } as AtlasConfig;
const TENANT = 'tenant-1';
const DEK_KEY = '_meta/dek.enc';
const LISTING = 'ListObjectsV2Command';

type FakeS3 = ReturnType<typeof fake_conditional_s3>;

/** The two ways a data key is created: a conditional write, and one Atlas checks itself. */
const CREATION_PATHS = [
  ['conditional writes', ENFORCING, new ConditionalWritePolicy('storage_lease')],
  ['a tenant scope', IGNORING, new ConditionalWritePolicy('single_writer')],
] as const;

function factory_over(
  s3: { send: unknown },
  policy = new ConditionalWritePolicy('storage_lease'),
): DefaultTenantContextFactory {
  return new DefaultTenantContextFactory(
    s3 as never,
    CONFIG,
    new BucketCache(),
    new ConfiguredBucketNameResolver(undefined),
    policy,
    new ExclusionOwnerLeases(new InProcessOwnerExclusion()),
  );
}

function bucket_holding(keys: readonly string[], behaviour = ENFORCING): FakeS3 {
  const s3 = fake_conditional_s3(behaviour);
  for (const key of keys) s3.objects.set(key, Buffer.from('ciphertext'));
  return s3;
}

const commands_of = (s3: FakeS3): string[] =>
  s3.send.mock.calls.map(([cmd]) => cmd.constructor.name);

const rejection_of = (run: Promise<unknown>): Promise<unknown> =>
  run.then(
    () => undefined,
    (err: unknown) => err,
  );

/** One object per place that holds something only the lost key can open. */
const ENCRYPTED_WITH_LOST_KEY = [
  'manifests/m/s.json',
  'data/m/0123',
  'attachments/m/0123',
  ...['onedrive', 'sharepoint'].flatMap((drive) => [
    `${drive}/manifests/o/s.json`,
    `${drive}/manifest-parts/o/s/00000.json`,
    `${drive}/index/o/runs/s.json`,
    `${drive}/data/o/0123`,
  ]),
  'teams/manifests/t/s.json',
  'teams/shards/t/c/0123.json',
  'teams/data/t/hosted/0123',
  'contacts/manifests/m/s.json',
  'contacts/data/m/0123',
  'contacts/photos/m/0123',
  'calendar/manifests/m/s.json',
  'calendar/data/m/0123',
  'calendar/attachments/m/0123',
  '_quarantine/manifests/m/s.json',
  'identity-registry.json',
];

/** Plaintext, rebuilt by the next backup, or not Atlas's at all: no backup is lost with the key. */
const NOTHING_LOST = [
  '_meta/tenant-lease.json',
  '_meta/outlook-leases/m.json',
  '_meta/outlook-erasures/m.json',
  '_meta/outlook-cursors/m.json',
  '_meta/outlook-manifests/owners/m/summary.json',
  '_meta/storage-check/probe',
  '_meta/replica.marker',
  'onedrive/_meta/o/lease.json',
  'onedrive/_meta/o/delta.json',
  'onedrive/staging/o/item-rand',
  'teams/_meta/t/checkpoints/c/head.json',
  'someone-elses/file.txt',
];

describe.each(CREATION_PATHS)('a missing data key with %s (issue #1216)', (_name, kind, policy) => {
  it.each(ENCRYPTED_WITH_LOST_KEY)(
    'refuses a bucket that holds %s and writes nothing',
    async (key) => {
      const s3 = bucket_holding([...NOTHING_LOST, key], kind);
      const before = new Map(s3.objects);

      const error = await rejection_of(factory_over(s3, policy).create(TENANT));

      expect(error).toBeInstanceOf(DataKeyMissingError);
      expect(error).toMatchObject({ tenant_id: TENANT, key: DEK_KEY, found_key: key });
      expect(s3.objects).toEqual(before);
      expect(s3.put_keys()).toEqual([]);
    },
  );

  it.each(MANIFEST_ROOTS)('refuses a bucket with a manifest under %s', async (root) => {
    const s3 = bucket_holding([`${root}o/s.json`], kind);

    const error = await rejection_of(factory_over(s3, policy).create(TENANT));

    expect(error).toBeInstanceOf(DataKeyMissingError);
    expect(s3.put_keys()).toEqual([]);
  });

  it('creates the key in an empty bucket, and in one that lost nothing', async () => {
    for (const keys of [[], NOTHING_LOST]) {
      const s3 = bucket_holding(keys, kind);
      (await factory_over(s3, policy).create(TENANT)).destroy();
      expect(s3.objects.has(DEK_KEY)).toBe(true);
    }
  });

  it('adopts the key another first backup stored while this one was looking', async () => {
    const s3 = bucket_holding([], kind);
    const first = await factory_over(s3, policy).create(TENANT);
    const stored_key = s3.objects.get(DEK_KEY)!;
    s3.objects.delete(DEK_KEY);
    // The other run stores its key, then a manifest, after this run's first look at the key.
    const answer = s3.send.getMockImplementation()!;
    s3.send.mockImplementation(async (cmd) => {
      if (cmd.constructor.name === LISTING && !s3.objects.has(DEK_KEY)) {
        s3.objects.set(DEK_KEY, stored_key);
        s3.objects.set('manifests/m/s.json', Buffer.from('ciphertext'));
      }
      return answer(cmd);
    });

    const second = await factory_over(s3, policy).create(TENANT);

    const sealed = first.encrypt(Buffer.from('hello'), 'manifests/m/s.json');
    expect(second.decrypt(sealed, 'manifests/m/s.json').toString()).toBe('hello');
    expect(s3.objects.get(DEK_KEY)).toEqual(stored_key);
  });

  it('fails on a listing error instead of taking the bucket for empty', async () => {
    const s3 = bucket_holding([], kind);
    const answer = s3.send.getMockImplementation()!;
    s3.send.mockImplementation(async (cmd) => {
      if (cmd.constructor.name === LISTING && cmd.input.Prefix === 'teams/manifests/') {
        throw Object.assign(new Error('Slow down'), { name: 'SlowDown' });
      }
      return answer(cmd);
    });

    await expect(factory_over(s3, policy).create(TENANT)).rejects.toThrow('Slow down');
    expect(s3.objects.size).toBe(0);
  });
});

describe('the cost and the way back (issue #1216)', () => {
  it('lists nothing when the key is there', async () => {
    const s3 = bucket_holding([]);
    (await factory_over(s3).create(TENANT)).destroy();
    s3.objects.set('manifests/m/s.json', Buffer.from('ciphertext'));
    s3.send.mockClear();

    (await factory_over(s3).create(TENANT)).destroy();
    (await factory_over(s3).create_readonly(TENANT)).destroy();

    expect(commands_of(s3)).not.toContain(LISTING);
  });

  it('asks for one key per prefix, never a full listing', async () => {
    const s3 = bucket_holding(ENCRYPTED_WITH_LOST_KEY);

    await rejection_of(factory_over(s3).create(TENANT));

    const listings = s3.send.mock.calls
      .map(([cmd]) => cmd)
      .filter((cmd) => cmd.constructor.name === LISTING);
    expect(listings.every((cmd) => cmd.input.MaxKeys === 1 && cmd.input.Prefix)).toBe(true);
    expect(new Set(listings.map((cmd) => cmd.input.Prefix)).size).toBe(listings.length);
  });

  it('opens old data again once the key object is back', async () => {
    const s3 = bucket_holding([]);
    const before = await factory_over(s3).create(TENANT);
    s3.objects.set('manifests/m/s.json', before.encrypt(Buffer.from('old'), 'manifests/m/s.json'));
    const stored_key = s3.objects.get(DEK_KEY)!;
    s3.objects.delete(DEK_KEY);
    expect(await rejection_of(factory_over(s3).create(TENANT))).toBeInstanceOf(DataKeyMissingError);

    s3.objects.set(DEK_KEY, stored_key);
    const after = await factory_over(s3).create(TENANT);

    const manifest = s3.objects.get('manifests/m/s.json')!;
    expect(after.decrypt(manifest, 'manifests/m/s.json').toString()).toBe('old');
  });
});

describe('a read-only context without a data key (issue #1216)', () => {
  it('says the key is missing, still as a NotFoundError', async () => {
    const s3 = bucket_holding(['teams/manifests/t/s.json']);

    const error = await rejection_of(factory_over(s3).create_readonly(TENANT));

    expect(error).toBeInstanceOf(DataKeyMissingError);
    expect(error).toBeInstanceOf(NotFoundError);
    expect(error).toMatchObject({
      code: 'ATLAS_NOT_FOUND',
      name: 'DataKeyMissingError',
      found_key: 'teams/manifests/t/s.json',
    });
  });

  it('still says no backups exist when nothing was lost', async () => {
    const error = await rejection_of(
      factory_over(bucket_holding(NOTHING_LOST)).create_readonly(TENANT),
    );

    expect(error).not.toBeInstanceOf(DataKeyMissingError);
    expect((error as Error).message).toBe(`No backups found for tenant ${TENANT}`);
  });

  it('fails on a refused listing instead of saying no backups exist', async () => {
    const s3 = bucket_holding(['manifests/m/s.json']);
    const answer = s3.send.getMockImplementation()!;
    s3.send.mockImplementation(async (cmd) => {
      if (cmd.constructor.name === LISTING) {
        throw Object.assign(new Error('Access Denied'), { name: 'AccessDenied' });
      }
      return answer(cmd);
    });

    await expect(factory_over(s3).create_readonly(TENANT)).rejects.toThrow('Access Denied');
  });
});
