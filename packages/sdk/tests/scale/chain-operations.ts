import { beforeAll, expect, it } from 'vitest';
import { Container } from 'inversify';
import {
  OWNER_LEASE_TOKEN,
  TENANT_CONTEXT_FACTORY_TOKEN,
  type TenantContext,
} from '@wisecom/atlas-types';
import { stub_owner_leases } from '@wisecom/atlas-types/testing/stub-owner-leases';
import { tenant_factory_for } from '@wisecom/atlas-types/testing/tenant-context/stub-tenant-context-factory';
import { read_item_pages } from '@/namespaces/snapshot-item-pages';
import { LIVE, MANIFESTS } from './generated-chain.fixtures';

/** One workload's chain, and the operations under test on its newest snapshot. */
export interface ChainOperations {
  readonly store: (manifest: number) => Promise<void>;
  readonly list: (page_size: number) => AsyncIterable<unknown[]>;
  readonly save: () => Promise<{ readonly items: number; readonly errors: string[] }>;
  readonly restore: () => Promise<{ readonly items: number; readonly errors: string[] }>;
  /** Items the restore wrote to the target so far. */
  readonly written: () => number;
}

/** A container with a workload's real services and repositories over the given bucket. */
export function workload_container(ctx: TenantContext, bind: (to: Container) => void): Container {
  const container = new Container();
  container.bind(TENANT_CONTEXT_FACTORY_TOKEN).toConstantValue(tenant_factory_for(ctx));
  container.bind(OWNER_LEASE_TOKEN).toConstantValue(stub_owner_leases().leases);
  bind(container);
  return container;
}

/** Stores the chain, then lists, saves and restores its newest snapshot. */
export function test_chain_operations(chain: ChainOperations): void {
  beforeAll(async () => {
    for (let manifest = 0; manifest < MANIFESTS; manifest++) await chain.store(manifest);
  });

  it('lists the snapshot in pages', async () => {
    let items = 0;
    for await (const page of read_item_pages(undefined, 'test', chain.list)) items += page.length;

    expect(items).toBe(LIVE);
  });

  it('saves the snapshot', async () => {
    expect(await chain.save()).toEqual({ items: LIVE, errors: [] });
  });

  it('restores the snapshot', async () => {
    expect(await chain.restore()).toEqual({ items: LIVE, errors: [] });
    expect(chain.written()).toBe(LIVE);
  });
}
