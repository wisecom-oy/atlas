import 'reflect-metadata';
import { vi } from 'vitest';
import type {
  Manifest,
  ObjectStorage,
  SyncOptions,
  TenantContext,
  TenantContextFactory,
} from '@wisecom/atlas-types';
import { in_memory_tenant_context } from '@wisecom/atlas-types/testing/tenant-context/in-memory-tenant-context';
import { stub_owner_leases } from '@wisecom/atlas-types/testing/stub-owner-leases';
import { S3MailboxDeltaCursorRepository } from '@/adapters/s3-mailbox-delta-cursor-repository.adapter';
import { S3OutlookManifestRepository } from '@/adapters/s3-outlook-manifest-repository.adapter';
import { MailboxSyncService } from '@/services/backup/mailbox-sync.service';
import { count_objects_by_snapshot } from '@/services/catalog/snapshot-object-count';
import { load_snapshot_chain } from '@/services/shared/manifest-chain';
import { merge_snapshot_entries } from '@/services/shared/manifest-entry-merger';
import {
  simulated_mailbox_connector,
  type RequestGate,
  type SimulatedMailbox,
} from './simulated-mailbox.fixtures';

export const OWNER = 'aaaaaaaa-0000-4000-8000-000000000001';
const TENANT = 'tenant-test';
const RUN_INTERVAL_MS = 60_000;

/** The newest snapshot as its readers see it. */
export interface NewestView {
  readonly snapshot_id: string;
  /** Every message its restore holds as `id@folder`, sorted. */
  readonly messages: string[];
  /** The message count its listing shows. */
  readonly listed_count: number | undefined;
}

/**
 * Backs a simulated mailbox up into an in-memory bucket through the real service and
 * repositories. Every Graph and storage request of a run passes the gate that run was given.
 * Install fake `Date` timers first: each run starts a minute after the one before.
 */
export class SimulatedBackupChain {
  private readonly _bucket = in_memory_tenant_context(TENANT);
  private readonly _manifests = new S3OutlookManifestRepository();

  constructor(private readonly _mailbox: SimulatedMailbox) {}

  /**
   * Runs one backup and returns how it ended: the result, or the error it rejected with. It reads
   * `mailbox` instead when one is given, for changes the simulated one cannot make.
   */
  async backup(
    options: SyncOptions = {},
    gate: RequestGate = () => undefined,
    mailbox: SimulatedMailbox = this._mailbox,
  ): Promise<unknown> {
    vi.setSystemTime(Date.now() + RUN_INTERVAL_MS);
    const ctx = { ...this._bucket.ctx, storage: gated_storage(this._bucket.ctx.storage, gate) };
    const factory = { create: async () => ctx } as unknown as TenantContextFactory;
    const service = new MailboxSyncService(
      factory,
      simulated_mailbox_connector(mailbox, gate),
      this._manifests,
      new S3MailboxDeltaCursorRepository(),
      stub_owner_leases().leases,
    );
    return service.sync_mailbox(TENANT, OWNER, options).catch((err: unknown) => err);
  }

  async newest(): Promise<NewestView> {
    const ctx = this.fresh_context();
    const { summaries } = await this._manifests.list_snapshot_summaries(ctx, OWNER);
    const head = summaries.reduce((a, b) => (b.created_at > a.created_at ? b : a));
    const merged = merge_snapshot_entries(
      await load_snapshot_chain(this._manifests, ctx, head.snapshot_id),
    );
    return {
      snapshot_id: head.snapshot_id,
      messages: merged.map((entry) => `${entry.object_id}@${entry.folder_id}`).sort(),
      listed_count: count_objects_by_snapshot(summaries).get(head.snapshot_id),
    };
  }

  /** Every stored manifest, newest first. */
  async manifests(): Promise<Manifest[]> {
    const all = await this._manifests.list_by_owner(this.fresh_context(), OWNER);
    return all.sort((a, b) => b.created_at.getTime() - a.created_at.getTime());
  }

  /** A context as a later process opens it, with nothing cached. */
  private fresh_context(): TenantContext {
    return { ...this._bucket.ctx };
  }
}

/** Passes every storage call through the gate before it reaches the bucket. */
function gated_storage(storage: ObjectStorage, gate: RequestGate): ObjectStorage {
  return new Proxy(storage, {
    get(target, property, receiver) {
      const member: unknown = Reflect.get(target, property, receiver);
      if (typeof member !== 'function') return member;
      return async (...args: unknown[]) => {
        gate(`${String(property)} ${String(args[0])}`);
        return (member as (...a: unknown[]) => unknown).apply(target, args);
      };
    },
  });
}
