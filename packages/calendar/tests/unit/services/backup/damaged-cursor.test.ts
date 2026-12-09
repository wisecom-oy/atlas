import 'reflect-metadata';

import { describe, expect, it } from 'vitest';
import { UnreadableStateError } from '@wisecom/atlas-types';
import { in_memory_tenant_context } from '@wisecom/atlas-types/testing/tenant-context/in-memory-tenant-context';
import {
  calendar_event,
  delta_of,
  fake_calendar_connector,
} from '@wisecom/atlas-types/testing/calendar/stub-calendar-ports';
import { memory_calendar_manifests } from '@wisecom/atlas-types/testing/calendar/stub-calendar-repositories';
import { tenant_factory_for } from '@wisecom/atlas-types/testing/tenant-context/stub-tenant-context-factory';
import { stub_owner_leases } from '@wisecom/atlas-types/testing/stub-owner-leases';
import { S3CalendarDeltaCursorRepository } from '@/adapters/s3-calendar-delta-cursor-repository.adapter';
import { CalendarBackupService } from '@/services/backup/backup.service';
import { calendar_delta_cursor_key } from '@/services/shared/storage-keys';

/** Issue #991: a damaged calendar cursor is named as sync state, and a full backup replaces it. */

const MAILBOX = '00000000-0000-0000-0000-00000000abcd';

function rig() {
  const harness = in_memory_tenant_context();
  const fake = fake_calendar_connector();
  fake.script.deltas = {
    'cal-default': delta_of('link-1', [calendar_event('e1')]),
    'cal-work': delta_of('link-2'),
  };
  const connector = fake.connector;
  const cursors = new S3CalendarDeltaCursorRepository();
  const service = new CalendarBackupService(
    tenant_factory_for(harness.ctx),
    connector,
    memory_calendar_manifests(),
    cursors,
    stub_owner_leases().leases,
  );
  harness.set_raw(calendar_delta_cursor_key(MAILBOX), Buffer.from('damaged'));
  return { harness, cursors, service };
}

describe('Calendar backup with a damaged delta cursor', () => {
  it('rejects an incremental run with the key, and says a full backup rebuilds it', async () => {
    const { service } = rig();

    const err = await service
      .backup_calendar('tenant-1', MAILBOX)
      .catch((reason: unknown) => reason);

    expect(err).toBeInstanceOf(UnreadableStateError);
    expect(err).toMatchObject({
      key: calendar_delta_cursor_key(MAILBOX),
      rebuilt_by_full_backup: true,
      code: 'ATLAS_CONTENT_UNREADABLE',
    });
  });

  it('completes a full run without reading it, and writes a readable cursor in its place', async () => {
    const { harness, cursors, service } = rig();

    const result = await service.backup_calendar('tenant-1', MAILBOX, { force_full: true });

    expect(result.summary.healthy).toBe(true);
    const cursor = await cursors.load(harness.ctx, MAILBOX);
    expect(cursor?.delta_link_by_calendar).toBeDefined();
  });
});
