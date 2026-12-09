import 'reflect-metadata';

import { describe, expect, it } from 'vitest';
import type { CalendarBackupOptions } from '@wisecom/atlas-types';
import { in_memory_tenant_context } from '@wisecom/atlas-types/testing/tenant-context/in-memory-tenant-context';
import {
  calendar_event,
  delta_of,
  fake_calendar_connector,
} from '@wisecom/atlas-types/testing/calendar/stub-calendar-ports';
import { memory_calendar_cursors } from '@wisecom/atlas-types/testing/calendar/stub-calendar-repositories';
import { tenant_factory_for } from '@wisecom/atlas-types/testing/tenant-context/stub-tenant-context-factory';
import { stub_owner_leases } from '@wisecom/atlas-types/testing/stub-owner-leases';
import { S3CalendarManifestRepository } from '@/adapters/s3-calendar-manifest-repository.adapter';
import { CALENDAR_SUMMARY_LAYOUT } from '@/adapters/calendar-snapshot-summary-layout';
import { CalendarBackupService } from '@/services/backup/backup.service';

/** Issue #987: a calendar backup reports the Object Lock policy it applied, as drive backups do. */

const MAILBOX = '00000000-0000-0000-0000-00000000abcd';
const DAY_MS = 86_400_000;

function rig() {
  const harness = in_memory_tenant_context();
  const fake = fake_calendar_connector();
  fake.script.deltas = {
    'cal-default': delta_of('link-1', [calendar_event('e1')]),
    'cal-work': delta_of('link-1'),
  };
  const manifests = new S3CalendarManifestRepository();
  const service = new CalendarBackupService(
    tenant_factory_for(harness.ctx),
    fake.connector,
    manifests,
    memory_calendar_cursors(),
    stub_owner_leases().leases,
  );
  const run = (options: CalendarBackupOptions = {}) =>
    service.backup_calendar('tenant-1', MAILBOX, options);
  const nothing_changes = (): void => {
    fake.script.deltas = { 'cal-default': delta_of('link-2'), 'cal-work': delta_of('link-2') };
  };
  return { harness, manifests, run, nothing_changes };
}

describe('Calendar backup Object Lock report (#987)', () => {
  it('records the policy on the manifest, the summary row and the result', async () => {
    const { harness, manifests, run } = rig();
    const before = Date.now();

    const result = await run({ object_lock_request: { mode: 'COMPLIANCE', retention_days: 30 } });

    const object_lock = result.object_lock;
    expect(object_lock?.requested).toEqual({ mode: 'COMPLIANCE', retention_days: 30 });
    expect(object_lock?.effective.mode).toBe('COMPLIANCE');
    expect(Date.parse(object_lock?.effective.retain_until ?? '')).toBeGreaterThanOrEqual(
      before + 30 * DAY_MS - 1000,
    );
    expect(result.snapshot?.object_lock).toEqual(object_lock);
    const listing = await manifests.list_readable_snapshots_by_mailbox(harness.ctx, MAILBOX);
    expect(listing.manifests[0]?.object_lock).toEqual(object_lock);
    const summaries = await manifests.list_snapshot_summaries(harness.ctx, MAILBOX);
    expect(summaries.summaries[0]?.object_lock).toEqual(object_lock?.effective);
  });

  it('records no policy for a run that requested none', async () => {
    const { harness, manifests, run } = rig();

    const result = await run();

    expect(result).not.toHaveProperty('object_lock');
    expect(result.snapshot).not.toHaveProperty('object_lock');
    const summaries = await manifests.list_snapshot_summaries(harness.ctx, MAILBOX);
    expect(summaries.summaries[0]).not.toHaveProperty('object_lock');
  });

  it('still reports the policy when the run changed nothing and wrote no snapshot', async () => {
    const { run, nothing_changes } = rig();
    await run();
    nothing_changes();

    const result = await run({ object_lock_request: { retention_days: 7 } });

    expect(result.snapshot).toBeUndefined();
    expect(result.object_lock).toMatchObject({
      requested: { retention_days: 7 },
      effective: { mode: 'GOVERNANCE' },
    });
  });
});

describe('Calendar summary row Object Lock field (#987)', () => {
  const common = {
    snapshot_id: 'cal-snap-1-abc',
    created_at: new Date('2026-01-01T00:00:00Z'),
    manifest_key: 'k',
    entry_count: 1,
    total_size_bytes: 1,
  };
  const row = { mailbox_id: MAILBOX, total_events: 1 };

  it('reads a row without the field, as rows of earlier releases are, as having no policy', () => {
    expect(CALENDAR_SUMMARY_LAYOUT.parse_details(row, common)).toEqual({ ...common, ...row });
  });

  it('drops a row whose stored policy is malformed, so the reader uses the manifest', () => {
    expect(
      CALENDAR_SUMMARY_LAYOUT.parse_details({ ...row, object_lock: { mode: 'FOREVER' } }, common),
    ).toBeUndefined();
  });
});
