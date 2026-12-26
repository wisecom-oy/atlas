import { createHash } from 'node:crypto';
import type {
  CalendarAttachmentRecord,
  CalendarEventEntry,
  TenantContext,
} from '@wisecom/atlas-types';
import { in_memory_tenant_context } from '@wisecom/atlas-types/testing/tenant-context/in-memory-tenant-context';
import { in_memory_versioned_storage } from '@wisecom/atlas-types/testing/object-storage/in-memory-versioned-storage';
import { tenant_factory_for } from '@wisecom/atlas-types/testing/tenant-context/stub-tenant-context-factory';
import { stub_owner_leases } from '@wisecom/atlas-types/testing/stub-owner-leases';
import { S3CalendarManifestRepository } from '@/adapters/s3-calendar-manifest-repository.adapter';
import { CalendarSnapshotPruneService } from '@/services/retention/prune.service';
import { calendar_attachment_key, calendar_data_key } from '@/services/shared/storage-keys';

export const MAILBOX = '00000000-0000-0000-0000-00000000abcd';
export const day = (n: number): Date => new Date(Date.UTC(2026, 0, n));
export const snapshot_id = (n: number): string => `cal-snap-${day(n).getTime()}-aaaaaa`;
const sha256 = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');

async function put(ctx: TenantContext, key: string, bytes: Buffer): Promise<void> {
  await ctx.storage.put(key, ctx.encrypt(bytes, key));
}

/** Stores an attachment and returns the record an event keeps of it. */
export async function attachment(
  ctx: TenantContext,
  id: string,
  content: string,
): Promise<CalendarAttachmentRecord> {
  const bytes = Buffer.from(content);
  const storage_key = calendar_attachment_key(MAILBOX, sha256(bytes));
  await put(ctx, storage_key, bytes);
  return {
    attachment_id: id,
    name: `${id}.pdf`,
    is_inline: false,
    storage_key,
    checksum: sha256(bytes),
    size_bytes: bytes.length,
  };
}

/** Stores an event and returns the entry a manifest records for it. */
export async function event(
  ctx: TenantContext,
  event_id: string,
  body: string,
  attachments: CalendarAttachmentRecord[] = [],
): Promise<CalendarEventEntry> {
  const bytes = Buffer.from(JSON.stringify({ id: event_id, body }));
  const storage_key = calendar_data_key(MAILBOX, sha256(bytes));
  await put(ctx, storage_key, bytes);
  return {
    event_id,
    calendar_id: 'cal-default',
    event_type: 'singleInstance',
    storage_key,
    checksum: sha256(bytes),
    size_bytes: bytes.length,
    ...(attachments.length > 0 ? { attachments } : {}),
  };
}

/** Two snapshots of one meeting, whose `minutes` attachment only the first one carries. */
export async function prune_rig() {
  const ctx: TenantContext = {
    ...in_memory_tenant_context('tenant-1').ctx,
    storage: in_memory_versioned_storage().storage,
  };
  const manifests = new S3CalendarManifestRepository();
  const save = (n: number, entries: CalendarEventEntry[]) =>
    manifests.save(ctx, {
      id: snapshot_id(n),
      tenant_id: 'tenant-1',
      mailbox_id: MAILBOX,
      snapshot_id: snapshot_id(n),
      created_at: day(n).toISOString(),
      total_events: entries.length,
      total_size_bytes: 0,
      calendars: [{ calendar_id: 'cal-default', display_name: 'Calendar', is_default: true }],
      entries,
    });
  const agenda = await attachment(ctx, 'agenda', 'agenda bytes');
  const minutes = await attachment(ctx, 'minutes', 'minutes bytes');
  const old_meeting = await event(ctx, 'meeting', 'v1', [agenda, minutes]);
  const meeting = await event(ctx, 'meeting', 'v2', [agenda]);
  await save(1, [old_meeting]);
  await save(2, [meeting]);
  const service = new CalendarSnapshotPruneService(
    tenant_factory_for(ctx),
    manifests,
    stub_owner_leases().leases,
  );
  return { ctx, service, manifests, agenda, minutes, old_meeting, meeting };
}
