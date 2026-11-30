import { vi, type Mock } from 'vitest';
import type {
  CalendarManifestRepository,
  ContactsManifestRepository,
  ManifestRepository,
  OneDriveManifestRepository,
  SharePointManifestRepository,
  TeamsIndexRepository,
  TenantContext,
  TenantContextFactory,
} from '@wisecom/atlas-types';
import { StorageUsageService } from '@/services/stats/storage-usage.service';
import type { S3Config } from '@/utils/config';
import {
  fake_inventory,
  MIXED_BUCKET,
  type FakeBucket,
  type FakeInventory,
} from './storage-usage.fixtures';

export const TENANT = '00000000-0000-0000-0000-000000000000';
export const PRIMARY_ENDPOINT = 'https://s3.primary.example';

export interface Harness {
  readonly service: StorageUsageService;
  readonly inventory: FakeInventory;
  readonly create_readonly: Mock;
}

export function harness(
  bucket: FakeBucket = MIXED_BUCKET,
  readonly_fails = false,
  onedrive_unreadable = false,
  s3_endpoint = PRIMARY_ENDPOINT,
): Harness {
  const inventory = fake_inventory(bucket);
  const ctx = { destroy: vi.fn() } as unknown as TenantContext;
  const create_readonly = vi.fn(async () => {
    if (readonly_fails) throw new Error('No backups found');
    return ctx;
  });
  const service = new StorageUsageService(
    () => inventory,
    { create_readonly } as unknown as TenantContextFactory,
    {
      list_all_manifests: async () => {
        throw new Error('Outlook manifests must not be read for logical bytes');
      },
      list_all_snapshot_summaries: async () => ({
        summaries: [{ owner_id: 'm1', aggregates: { entry_size_bytes: 150 } }],
        unreadable_keys: [],
      }),
    } as unknown as ManifestRepository,
    {
      list_all_manifests: async () => {
        throw new Error('drive manifests must not be read for logical bytes');
      },
      list_all_snapshot_summaries: async () => ({
        summaries: [{ total_size_bytes: 4000 }],
        unreadable_keys: onedrive_unreadable ? ['onedrive/manifests/m1/damaged.json'] : [],
      }),
    } as unknown as OneDriveManifestRepository,
    {
      list_all_manifests: async () => {
        throw new Error('drive manifests must not be read for logical bytes');
      },
      list_all_snapshot_summaries: async () => ({ summaries: [], unreadable_keys: [] }),
    } as unknown as SharePointManifestRepository,
    {
      // Two snapshots of one team; only the newest counts, because each holds the whole team.
      async *stream_team_summaries() {
        yield {
          summaries: [
            { team_id: 't1', created_at: new Date('2026-01-01'), size_bytes: 650 },
            { team_id: 't1', created_at: new Date('2026-01-02'), size_bytes: 700 },
          ],
        };
      },
    } as unknown as TeamsIndexRepository,
    {
      list_all_snapshot_summaries: async () => ({
        summaries: [
          { mailbox_id: 'm1', created_at: new Date('2026-01-02'), total_size_bytes: 30 },
          { mailbox_id: 'm1', created_at: new Date('2026-01-01'), total_size_bytes: 25 },
        ],
        unreadable_keys: [],
      }),
    } as unknown as ContactsManifestRepository,
    {
      list_all_snapshot_summaries: async () => ({ summaries: [], unreadable_keys: [] }),
    } as unknown as CalendarManifestRepository,
    { s3_endpoint, s3_region: 'us-east-1' } as S3Config,
    { resolve: () => ({ name: `atlas-${TENANT}`, configured: false }) },
  );
  return { service, inventory, create_readonly };
}
