import 'reflect-metadata';
import { afterEach, beforeEach, describe, it, vi } from 'vitest';
import type { RetentionRig } from '@wisecom/atlas-types/testing/retention-extension/retention-rig';
import { RETENTION_SCENARIOS } from '@wisecom/atlas-types/testing/retention-extension/retention-scenarios';
import { stub_owner_leases } from '@wisecom/atlas-types/testing/stub-owner-leases';
import { in_memory_tenant_context } from '@wisecom/atlas-types/testing/tenant-context/in-memory-tenant-context';
import { tenant_factory_for } from '@wisecom/atlas-types/testing/tenant-context/stub-tenant-context-factory';
import { S3MailboxDeltaCursorRepository } from '@/adapters/s3-mailbox-delta-cursor-repository.adapter';
import { S3OutlookManifestRepository } from '@/adapters/s3-outlook-manifest-repository.adapter';
import { MailboxSyncService } from '@/services/backup/mailbox-sync.service';
import { simulated_mailbox_connector, SimulatedMailbox } from './simulated-mailbox.fixtures';

const OWNER = '00000000-0000-0000-0000-00000000abcd';

function outlook_retention_rig(): RetentionRig {
  const bucket = in_memory_tenant_context();
  const mailbox = new SimulatedMailbox(['f1']);
  const service = new MailboxSyncService(
    tenant_factory_for(bucket.ctx),
    simulated_mailbox_connector(mailbox, () => undefined),
    new S3OutlookManifestRepository(),
    new S3MailboxDeltaCursorRepository(),
    stub_owner_leases().leases,
  );
  return {
    bucket,
    is_chain: true,
    is_content: (key) => key.startsWith('data/'),
    move_clock: (milliseconds) => void vi.setSystemTime(Date.now() + milliseconds),
    put: (item) => mailbox.put(item, 'f1'),
    back_up: async (options = {}) => {
      vi.advanceTimersByTime(60_000);
      const result = await service.sync_mailbox('tenant-1', OWNER, options);
      const { folder_errors } = result.summary;
      const healthy = folder_errors.length === 0;
      return { healthy, errors: folder_errors, report: result.retention_extension };
    },
  };
}

beforeEach(() => vi.useFakeTimers({ toFake: ['Date'] }));
afterEach(() => vi.useRealTimers());

describe('a mailbox backup that extends retention (issue #1214)', () => {
  it.each(RETENTION_SCENARIOS)('$name', ({ run }) => run(outlook_retention_rig()));
});
