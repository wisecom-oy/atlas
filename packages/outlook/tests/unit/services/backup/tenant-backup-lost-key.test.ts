import 'reflect-metadata';
import { describe, expect, it, vi } from 'vitest';
import { Container } from 'inversify';
import {
  BACKUP_USE_CASE_TOKEN,
  DataKeyMissingError,
  MAILBOX_DISCOVERY_TOKEN,
  MANIFEST_REPOSITORY_TOKEN,
  TENANT_CONTEXT_FACTORY_TOKEN,
} from '@wisecom/atlas-types';
import { DefaultTenantBackupOrchestrator } from '@/services/backup/tenant-backup-orchestrator';

describe('a tenant backup into a bucket that lost its data key (issue #1216)', () => {
  it('stops at the first mailbox and rejects with the error, not a list of failed mailboxes', async () => {
    const lost_key = new DataKeyMissingError('t1', '_meta/dek.enc', 'manifests/m/s.json');
    const sync_mailbox = vi.fn().mockRejectedValue(lost_key);
    const container = new Container();
    container.bind(BACKUP_USE_CASE_TOKEN).toConstantValue({ sync_mailbox });
    container.bind(MAILBOX_DISCOVERY_TOKEN).toConstantValue({
      list_tenant_mailboxes: async () =>
        ['a@t.com', 'b@t.com', 'c@t.com'].map((mail) => ({
          user_id: `uid-${mail}`,
          mail,
          display_name: mail,
          has_exchange_license: true,
        })),
    });
    container.bind(MANIFEST_REPOSITORY_TOKEN).toConstantValue({ list_owner_ids: async () => [] });
    container
      .bind(TENANT_CONTEXT_FACTORY_TOKEN)
      .toConstantValue({ create_storage_only: async () => ({}) });
    container.bind(DefaultTenantBackupOrchestrator).toSelf();

    const run = container
      .get(DefaultTenantBackupOrchestrator)
      .backup_tenant('t1', { concurrency: 1 });

    await expect(run).rejects.toBe(lost_key);
    expect(sync_mailbox).toHaveBeenCalledTimes(1);
  });
});
