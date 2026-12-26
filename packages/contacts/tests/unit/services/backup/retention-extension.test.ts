import 'reflect-metadata';

import { afterEach, beforeEach, describe, it, vi } from 'vitest';
import type { GraphContactPayload } from '@wisecom/atlas-types';
import { contact, fake_connector } from '@wisecom/atlas-types/testing/contacts/stub-contacts-ports';
import { memory_cursors } from '@wisecom/atlas-types/testing/contacts/stub-contacts-ports';
import type { RetentionRig } from '@wisecom/atlas-types/testing/retention-extension/retention-rig';
import { RETENTION_SCENARIOS } from '@wisecom/atlas-types/testing/retention-extension/retention-scenarios';
import { stub_owner_leases } from '@wisecom/atlas-types/testing/stub-owner-leases';
import { in_memory_tenant_context } from '@wisecom/atlas-types/testing/tenant-context/in-memory-tenant-context';
import { tenant_factory_for } from '@wisecom/atlas-types/testing/tenant-context/stub-tenant-context-factory';
import { S3ContactsManifestRepository } from '@/adapters/s3-contacts-manifest-repository.adapter';
import { ContactsBackupService } from '@/services/backup/backup.service';

const MAILBOX = '00000000-0000-0000-0000-00000000abcd';

function contacts_retention_rig(): RetentionRig {
  const bucket = in_memory_tenant_context();
  const { connector, script } = fake_connector();
  const pending: GraphContactPayload[] = [];
  const service = new ContactsBackupService(
    tenant_factory_for(bucket.ctx),
    connector,
    new S3ContactsManifestRepository(),
    memory_cursors(),
    stub_owner_leases().leases,
  );
  let changes = 0;
  return {
    bucket,
    is_chain: false,
    is_content: (key) => key.startsWith('contacts/data/'),
    move_clock: (milliseconds) => void vi.setSystemTime(Date.now() + milliseconds),
    put: (item) => void pending.push(contact(item, `Contact ${item} ${++changes}`)),
    back_up: async (options = {}) => {
      vi.advanceTimersByTime(1000);
      const delta_link = `link-${changes}`;
      script.deltas = {
        'f-default': { upserted: pending.splice(0), removed_ids: [], delta_link, reset: false },
        'f-sub': { upserted: [], removed_ids: [], delta_link, reset: false },
      };
      const result = await service.backup_contacts('tenant-1', MAILBOX, options);
      const { healthy, errors } = result.summary;
      return { healthy, errors, report: result.retention_extension };
    },
  };
}

beforeEach(() => vi.useFakeTimers({ toFake: ['Date'] }));
afterEach(() => vi.useRealTimers());

describe('a Contacts backup that extends retention (issue #1214)', () => {
  it.each(RETENTION_SCENARIOS)('$name', ({ run }) => run(contacts_retention_rig()));
});
