import 'reflect-metadata';

import { afterEach, beforeEach, describe, it, vi } from 'vitest';
import type { GraphEventPayload } from '@wisecom/atlas-types';
import {
  calendar_event,
  delta_of,
  fake_calendar_connector,
} from '@wisecom/atlas-types/testing/calendar/stub-calendar-ports';
import { memory_calendar_cursors } from '@wisecom/atlas-types/testing/calendar/stub-calendar-repositories';
import type { RetentionRig } from '@wisecom/atlas-types/testing/retention-extension/retention-rig';
import { RETENTION_SCENARIOS } from '@wisecom/atlas-types/testing/retention-extension/retention-scenarios';
import { stub_owner_leases } from '@wisecom/atlas-types/testing/stub-owner-leases';
import { in_memory_tenant_context } from '@wisecom/atlas-types/testing/tenant-context/in-memory-tenant-context';
import { tenant_factory_for } from '@wisecom/atlas-types/testing/tenant-context/stub-tenant-context-factory';
import { S3CalendarManifestRepository } from '@/adapters/s3-calendar-manifest-repository.adapter';
import { CalendarBackupService } from '@/services/backup/backup.service';

const MAILBOX = '00000000-0000-0000-0000-00000000abcd';

function calendar_retention_rig(): RetentionRig {
  const bucket = in_memory_tenant_context();
  const { connector, script } = fake_calendar_connector();
  const pending: GraphEventPayload[] = [];
  const service = new CalendarBackupService(
    tenant_factory_for(bucket.ctx),
    connector,
    new S3CalendarManifestRepository(),
    memory_calendar_cursors(),
    stub_owner_leases().leases,
  );
  let changes = 0;
  return {
    bucket,
    is_chain: false,
    is_content: (key) => key.startsWith('calendar/data/'),
    move_clock: (milliseconds) => void vi.setSystemTime(Date.now() + milliseconds),
    put: (item) => void pending.push(calendar_event(item, { subject: `${item} ${++changes}` })),
    back_up: async (options = {}) => {
      vi.advanceTimersByTime(1000);
      const link = `link-${changes}`;
      script.deltas = {
        'cal-default': delta_of(link, pending.splice(0)),
        'cal-work': delta_of(link),
      };
      const result = await service.backup_calendar('tenant-1', MAILBOX, options);
      const { healthy, errors } = result.summary;
      return { healthy, errors, report: result.retention_extension };
    },
  };
}

beforeEach(() => vi.useFakeTimers({ toFake: ['Date'] }));
afterEach(() => vi.useRealTimers());

describe('a calendar backup that extends retention (issue #1214)', () => {
  it.each(RETENTION_SCENARIOS)('$name', ({ run }) => run(calendar_retention_rig()));
});
