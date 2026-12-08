import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Mock } from 'vitest';
import type { AtlasInstance, AtlasInstanceConfig } from '@wisecom/atlas-types';
import { createAtlasInstance } from '@/instance-lifecycle/atlas-instance.adapter';

// Issue #987: a host reads the Object Lock policy of a Contacts, Calendar or Teams recovery point
// from the backup result and the snapshot listings, in the SDK's camelCase.

const OWNER_ID = '00000000-0000-0000-0000-000000000001';
const TEAM_ID = '00000000-0000-0000-0000-000000000042';
const CONFIG: AtlasInstanceConfig = {
  tenantId: 'test-tenant-id',
  clientId: 'cid',
  clientSecret: 'csecret',
  s3Endpoint: 'http://localhost:9000',
  s3AccessKey: 'ak',
  s3SecretKey: 'sk',
  encryptionPassphrase: '<redacted>'.repeat(2),
};

const RETAIN_UNTIL = '2099-01-01T00:00:00.000Z';
const STORED_LOCK = {
  requested: { mode: 'COMPLIANCE', retention_days: 30 },
  effective: { mode: 'COMPLIANCE', retain_until: RETAIN_UNTIL },
};
const SDK_LOCK = {
  requested: { mode: 'COMPLIANCE', retentionDays: 30 },
  effective: { mode: 'COMPLIANCE', retainUntil: RETAIN_UNTIL },
};

const resolved = (value: unknown): Mock => vi.fn().mockResolvedValue(value);

const snapshot = { snapshot_id: 'snap-1', object_lock: STORED_LOCK, entries: [] };
const summary = { snapshot_id: 'snap-1', object_lock: STORED_LOCK.effective };
const result = { snapshot, object_lock: STORED_LOCK, summary: {} };

const mocks: Record<string, unknown> = {
  ContactsBackupUseCase: { backup_contacts: resolved(result) },
  ContactsCatalogUseCase: {
    list_contacts_snapshots: resolved([snapshot]),
    list_contacts_snapshot_summaries: resolved([summary]),
  },
  CalendarBackupUseCase: { backup_calendar: resolved(result) },
  CalendarCatalogUseCase: {
    list_calendar_snapshots: resolved([snapshot]),
    list_calendar_snapshot_summaries: resolved([summary]),
  },
  TeamsBackupUseCase: { backup_team: resolved(result) },
  TeamsCatalogUseCase: {
    list_teams_snapshots: resolved({
      indexes: [{ ...snapshot, incomplete_channel_ids: ['channel-1'] }, snapshot],
      unreadable_keys: [],
    }),
  },
  UserIdentityResolver: { resolve_user: resolved(undefined) },
};

vi.mock('@/container', () => ({
  create_container_from_config: vi.fn(() => ({
    get: vi.fn((token: symbol) => mocks[token.description!] ?? {}),
  })),
}));

describe('Contacts, Calendar and Teams Object Lock report through the SDK (#987)', () => {
  let atlas: AtlasInstance;

  beforeEach(() => {
    vi.clearAllMocks();
    atlas = createAtlasInstance(CONFIG);
  });

  it('returns the Contacts policy on the backup result and both listings', async () => {
    const backup = await atlas.contacts.backup(OWNER_ID);
    const snapshots = await atlas.contacts.listSnapshots(OWNER_ID);
    const summaries = await atlas.contacts.listSnapshotSummaries(OWNER_ID);

    expect(backup.objectLock).toEqual(SDK_LOCK);
    expect(backup.snapshot?.objectLock).toEqual(SDK_LOCK);
    expect(snapshots[0]?.objectLock).toEqual(SDK_LOCK);
    expect(summaries[0]?.objectLock).toEqual(SDK_LOCK.effective);
  });

  it('returns the Calendar policy on the backup result and both listings', async () => {
    const backup = await atlas.calendar.backup(OWNER_ID);
    const snapshots = await atlas.calendar.listSnapshots(OWNER_ID);
    const summaries = await atlas.calendar.listSnapshotSummaries(OWNER_ID);

    expect(backup.objectLock).toEqual(SDK_LOCK);
    expect(backup.snapshot?.objectLock).toEqual(SDK_LOCK);
    expect(snapshots[0]?.objectLock).toEqual(SDK_LOCK);
    expect(summaries[0]?.objectLock).toEqual(SDK_LOCK.effective);
  });

  it('returns the Teams policy on the backup result and the snapshot listing', async () => {
    const backup = await atlas.teams.backup(TEAM_ID);
    const listing = await atlas.teams.listSnapshots(TEAM_ID);

    expect(backup.objectLock).toEqual(SDK_LOCK);
    expect(backup.snapshot?.objectLock).toEqual(SDK_LOCK);
    expect(listing.indexes[0]?.objectLock).toEqual(SDK_LOCK);
  });

  it('returns incomplete channel IDs on the SDK listing and still reads older indexes', async () => {
    const { indexes } = await atlas.teams.listSnapshots(TEAM_ID);

    expect(indexes[0]?.incompleteChannelIds).toEqual(['channel-1']);
    expect(indexes[1]?.incompleteChannelIds).toBeUndefined();
  });
});
