import 'reflect-metadata';

import { describe, expect, it } from 'vitest';
import type { ContactsBackupOptions } from '@wisecom/atlas-types';
import { in_memory_tenant_context } from '@wisecom/atlas-types/testing/tenant-context/in-memory-tenant-context';
import {
  contact,
  fake_connector,
  memory_cursors,
} from '@wisecom/atlas-types/testing/contacts/stub-contacts-ports';
import { tenant_factory_for } from '@wisecom/atlas-types/testing/tenant-context/stub-tenant-context-factory';
import { stub_owner_leases } from '@wisecom/atlas-types/testing/stub-owner-leases';
import { S3ContactsManifestRepository } from '@/adapters/s3-contacts-manifest-repository.adapter';
import { CONTACTS_SUMMARY_LAYOUT } from '@/adapters/contacts-snapshot-summary-layout';
import { ContactsBackupService } from '@/services/backup/backup.service';

/** Issue #987: a contacts backup reports the Object Lock policy it applied, as drive backups do. */

const MAILBOX = '00000000-0000-0000-0000-00000000abcd';
const DAY_MS = 86_400_000;

function rig() {
  const harness = in_memory_tenant_context();
  const { connector, script } = fake_connector();
  const empty = { upserted: [], removed_ids: [], delta_link: 'link-2', reset: false };
  script.deltas = {
    'f-default': { upserted: [contact('c1')], removed_ids: [], delta_link: 'link-1', reset: false },
    'f-sub': empty,
  };
  const manifests = new S3ContactsManifestRepository();
  const service = new ContactsBackupService(
    tenant_factory_for(harness.ctx),
    connector,
    manifests,
    memory_cursors(),
    stub_owner_leases().leases,
  );
  const run = (options: ContactsBackupOptions = {}) =>
    service.backup_contacts('tenant-1', MAILBOX, options);
  const nothing_changes = (): void => {
    script.deltas = { 'f-default': empty, 'f-sub': empty };
  };
  return { harness, manifests, run, nothing_changes };
}

describe('Contacts backup Object Lock report (#987)', () => {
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

describe('Contacts summary row Object Lock field (#987)', () => {
  const common = {
    snapshot_id: 'ct-snap-1-abc',
    created_at: new Date('2026-01-01T00:00:00Z'),
    manifest_key: 'k',
    entry_count: 1,
    total_size_bytes: 1,
  };
  const row = { mailbox_id: MAILBOX, total_contacts: 1 };

  it('reads a row without the field, as rows of earlier releases are, as having no policy', () => {
    expect(CONTACTS_SUMMARY_LAYOUT.parse_details(row, common)).toEqual({
      ...common,
      ...row,
    });
  });

  it('drops a row whose stored policy is malformed, so the reader uses the manifest', () => {
    expect(
      CONTACTS_SUMMARY_LAYOUT.parse_details({ ...row, object_lock: { mode: 'FOREVER' } }, common),
    ).toBeUndefined();
  });
});
