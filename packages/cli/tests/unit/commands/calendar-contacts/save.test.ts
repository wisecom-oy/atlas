import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { Container } from 'inversify';
import { logger } from '@wisecom/atlas-core';
import {
  CALENDAR_SAVE_USE_CASE_TOKEN,
  CONTACTS_SAVE_USE_CASE_TOKEN,
  USER_IDENTITY_RESOLVER_TOKEN,
  type CalendarSaveResult,
  type ContactsSaveResult,
} from '@wisecom/atlas-types';
import { execute_calendar_save } from '@/commands/calendar/save.handlers';
import { execute_contacts_save } from '@/commands/contacts/save.handlers';

vi.mock('@/ui/render', () => ({ render_static_view: vi.fn(async () => {}) }));

const TENANT = 'tenant-example';
const MAILBOX = '00000000-0000-0000-0000-00000000abcd';
const OUTPUT = 'export.zip';

const CONTACTS_RESULT: ContactsSaveResult = {
  snapshot_id: 'ct-snap-1',
  folders_saved: 1,
  contacts_saved: 2,
  photos_saved: 1,
  errors: [],
  output_path: OUTPUT,
  total_bytes: 2048,
  interrupted: false,
};

const CALENDAR_RESULT: CalendarSaveResult = {
  snapshot_id: 'cal-snap-1',
  calendars_saved: 1,
  events_saved: 3,
  attachments_saved: 0,
  warnings: [],
  errors: [],
  output_path: OUTPUT,
  total_bytes: 2048,
  interrupted: false,
};

/** A container with the save port and an identity resolver that records any lookup. */
function container_with(
  token: symbol,
  save_snapshot: Mock,
): { container: Container; resolve_user: Mock } {
  const resolve_user = vi.fn();
  const container = new Container();
  container.bind(token).toConstantValue({ save_snapshot });
  container.bind(USER_IDENTITY_RESOLVER_TOKEN).toConstantValue({ resolve_user });
  return { container, resolve_user };
}

const WORKLOADS = [
  {
    name: 'contacts',
    token: CONTACTS_SAVE_USE_CASE_TOKEN,
    result: CONTACTS_RESULT,
    run: execute_contacts_save,
  },
  {
    name: 'calendar',
    token: CALENDAR_SAVE_USE_CASE_TOKEN,
    result: CALENDAR_RESULT,
    run: execute_calendar_save,
  },
] as const;

describe.each(WORKLOADS)('atlas $name save', ({ token, result, run }) => {
  let container: Container;
  let save_snapshot: Mock;
  let resolve_user: Mock;

  beforeEach(() => {
    save_snapshot = vi.fn().mockResolvedValue(result);
    ({ container, resolve_user } = container_with(token, save_snapshot));
    vi.spyOn(logger, 'success').mockImplementation(() => {});
    vi.spyOn(logger, 'warn').mockImplementation(() => {});
    vi.spyOn(logger, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    process.exitCode = undefined;
    vi.restoreAllMocks();
  });

  const options = {
    tenant: TENANT,
    mailbox: MAILBOX,
    snapshot: 'snap-1',
    output: OUTPUT,
    yes: true,
  };

  it('saves the snapshot of the mailbox given by object ID and reports where it went', async () => {
    await run(container, options);

    expect(save_snapshot).toHaveBeenCalledWith(
      TENANT,
      MAILBOX,
      expect.objectContaining({ snapshot_id: 'snap-1', output_path: OUTPUT }),
    );
    // An object ID needs no identity lookup, so the run reaches nothing but storage.
    expect(resolve_user).not.toHaveBeenCalled();
    expect(logger.success).toHaveBeenCalledWith(`Saved to ${OUTPUT} (0.0 MB)`);
    expect(process.exitCode).toBeUndefined();
  });

  it('exits 2 and says what the archive lacks when an item was left out', async () => {
    save_snapshot.mockResolvedValue({
      ...result,
      errors: ['item "A": left out, object is missing'],
    });

    await run(container, options);

    expect(process.exitCode).toBe(2);
    expect(logger.success).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('"left_out"'));
  });

  it('exits 2 and calls an interrupted archive incomplete', async () => {
    save_snapshot.mockResolvedValue({ ...result, interrupted: true });

    await run(container, options);

    expect(process.exitCode).toBe(2);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('"complete": false'));
  });
});

describe('atlas calendar save warnings', () => {
  it('lists what the .ics could not express without failing the run', async () => {
    const warning = 'event "Festival": recurrence pattern "lunar" has no iCalendar form';
    const { container } = container_with(
      CALENDAR_SAVE_USE_CASE_TOKEN,
      vi.fn().mockResolvedValue({ ...CALENDAR_RESULT, warnings: [warning] }),
    );
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    vi.spyOn(logger, 'success').mockImplementation(() => {});

    await execute_calendar_save(container, {
      tenant: TENANT,
      mailbox: MAILBOX,
      snapshot: 'snap-1',
      output: OUTPUT,
      yes: true,
    });

    expect(warn).toHaveBeenCalledWith(`  ${warning}`);
    expect(process.exitCode).toBeUndefined();
    vi.restoreAllMocks();
  });
});
