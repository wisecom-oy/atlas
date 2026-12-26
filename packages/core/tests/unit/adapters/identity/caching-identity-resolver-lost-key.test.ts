import { describe, expect, it, vi } from 'vitest';
import type { ResolvedUserIdentity, TenantContext } from '@wisecom/atlas-types';
import { DataKeyMissingError } from '@wisecom/atlas-types';
import { InMemoryIdentityRegistryRepository } from '@wisecom/atlas-types/testing/in-memory-identity-registry';
import { CachingIdentityResolver } from '@/adapters/identity/caching-identity-resolver.adapter';

const TENANT = 'tenant-lost';
const ALICE: ResolvedUserIdentity = {
  object_id: 'oid-alice',
  display_name: 'Alice',
  email: 'alice@example.com',
};
const LOST_KEY = new DataKeyMissingError(TENANT, '_meta/dek.enc', 'identity-registry.json');

/** A resolver over a bucket whose data key is lost, until `put_key_back` is called. */
function resolver_without_key(resolve_user: () => Promise<ResolvedUserIdentity>) {
  const context = { destroy: vi.fn() } as unknown as TenantContext;
  const create_readonly = vi.fn().mockRejectedValue(LOST_KEY);
  const registry = new InMemoryIdentityRegistryRepository();
  const resolver = new CachingIdentityResolver(
    { resolve_user, resolve_by_object_id: vi.fn() },
    registry,
    {
      create: vi.fn().mockRejectedValue(LOST_KEY),
      create_readonly,
      create_storage_only: vi.fn().mockResolvedValue(context),
    },
    { tenant_id: TENANT },
  );
  return { resolver, put_key_back: () => create_readonly.mockResolvedValue(context), registry };
}

const user_is_gone = () => Promise.reject(Object.assign(new Error('gone'), { statusCode: 404 }));

describe('CachingIdentityResolver on a bucket that lost its data key (issue #1216)', () => {
  it('reports the lost key for a user Graph no longer knows, not a user never backed up', async () => {
    const { resolver } = resolver_without_key(user_is_gone);

    await expect(resolver.resolve_user(TENANT, ALICE.email)).rejects.toBe(LOST_KEY);
  });

  it('still resolves a user Graph knows, so a deletion by address works without the key', async () => {
    const { resolver } = resolver_without_key(async () => ALICE);

    await expect(
      resolver.resolve_user(TENANT, ALICE.email, { purpose: 'stored_backups' }),
    ).resolves.toEqual(ALICE);
  });

  it('reads the registry again once the key is back', async () => {
    const { resolver, put_key_back, registry } = resolver_without_key(user_is_gone);
    await expect(resolver.resolve_user(TENANT, ALICE.email)).rejects.toBe(LOST_KEY);
    const load = vi.spyOn(registry, 'load');

    put_key_back();

    await expect(resolver.resolve_user(TENANT, ALICE.email)).rejects.toThrow(
      'never been backed up',
    );
    expect(load).toHaveBeenCalledTimes(1);
  });
});
