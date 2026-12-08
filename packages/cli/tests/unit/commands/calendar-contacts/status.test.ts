import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { Command } from 'commander';
import { Container } from 'inversify';
import 'reflect-metadata';
import {
  AuthError,
  CALENDAR_STATUS_USE_CASE_TOKEN,
  CONTACTS_STATUS_USE_CASE_TOKEN,
  GraphUnavailableError,
  MailboxNotLicensedError,
  ThrottledError,
  USER_IDENTITY_RESOLVER_TOKEN,
} from '@wisecom/atlas-types';
import { ATLAS_CONFIG_TOKEN } from '@wisecom/atlas-core';
import { describe_peek_error } from '@wisecom/atlas-core/services/shared/status-peek/status-peek-error';
import { register_calendar_command } from '@/commands/calendar/calendar.command';
import { register_contacts_command } from '@/commands/contacts/contacts.command';
import {
  capture_stdout,
  type CapturedStdout,
} from '@wisecom/atlas-types/testing/process-io/captured-stdout';
import { handle_fatal_error } from '@/fatal-error';

const OWNER_EMAIL = 'john.doe@example.com';
const OWNER_ID = 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d';
const THROTTLED = describe_peek_error(new ThrottledError('retry budget exhausted'));
const UNAVAILABLE = describe_peek_error(
  new GraphUnavailableError('Graph kept answering 503', { retries: 12, elapsed_ms: 60_000 }),
);
const FAILED = describe_peek_error(new Error('delta read failed'));

interface Row {
  readonly name: string;
  readonly has_backup?: boolean;
  readonly pending_new?: number;
  readonly pending_removed?: number;
  readonly pending_capped?: boolean;
  readonly checkpoint_expired?: boolean;
  readonly peek_error?: string;
}

/** A status result in the shape of one workload: its rows under `calendars` or `folders`. */
function result_for(workload: string, rows: Row[], extra: Record<string, unknown> = {}) {
  const items = rows.map((row, index) => {
    const pending = (row.pending_new ?? 0) + (row.pending_removed ?? 0);
    const has_backup = row.has_backup ?? true;
    const ids =
      workload === 'calendar'
        ? { calendar_id: `id-${index}`, calendar_name: row.name }
        : { folder_id: `id-${index}`, folder_name: row.name };
    return {
      ...ids,
      has_backup,
      pending_new: row.pending_new ?? 0,
      pending_removed: row.pending_removed ?? 0,
      pending_capped: row.pending_capped ?? false,
      checkpoint_expired: row.checkpoint_expired ?? false,
      is_up_to_date:
        has_backup && pending === 0 && row.peek_error === undefined && !row.checkpoint_expired,
      ...(row.peek_error === undefined ? {} : { peek_error: row.peek_error }),
    };
  });
  const total = items.reduce((sum, item) => sum + item.pending_new + item.pending_removed, 0);
  return {
    owner_id: OWNER_ID,
    last_backup_at: new Date('2026-08-01T10:00:00Z'),
    last_snapshot_id: 'snap-1',
    ...(workload === 'calendar'
      ? { total_calendars: items.length, calendars: items }
      : { total_folders: items.length, folders: items }),
    is_up_to_date: items.every((item) => item.is_up_to_date),
    total_pending_changes: total,
    pending_capped: items.some((item) => item.pending_capped),
    ...extra,
  };
}

const WORKLOADS = [
  {
    workload: 'calendar',
    token: CALENDAR_STATUS_USE_CASE_TOKEN,
    method: 'check_calendar_status',
    names: ['Calendar', 'Work'],
    noun: 'calendar',
    subject: 'Calendars',
  },
  {
    workload: 'contacts',
    token: CONTACTS_STATUS_USE_CASE_TOKEN,
    method: 'check_contacts_status',
    names: ['Contacts', 'Suppliers/Europe'],
    noun: 'folder',
    subject: 'Contacts',
  },
] as const;

describe.each(WORKLOADS)(
  '$workload status',
  ({ workload, token, method, names, noun, subject }) => {
    let previous: typeof process.exitCode;
    let output: string[];
    let peek: Mock;
    let resolve_user: Mock;
    let program: Command;
    let stdout: CapturedStdout;

    beforeEach(() => {
      stdout = capture_stdout({ columns: 120 });
      previous = process.exitCode;
      process.exitCode = undefined;
      output = [];
      const capture = (...args: unknown[]): void => {
        output.push(args.join(' '));
      };
      vi.spyOn(console, 'log').mockImplementation(capture);
      vi.spyOn(console, 'warn').mockImplementation(capture);
      vi.spyOn(console, 'error').mockImplementation(capture);

      peek = vi.fn();
      resolve_user = vi.fn().mockResolvedValue({ object_id: OWNER_ID, email: OWNER_EMAIL });
      const container = new Container();
      container.bind(token).toConstantValue({ [method]: peek });
      container.bind(USER_IDENTITY_RESOLVER_TOKEN).toConstantValue({ resolve_user });
      container.bind(ATLAS_CONFIG_TOKEN).toConstantValue({ tenant_id: 'test-tenant' });
      program = new Command();
      program.exitOverride();
      register_calendar_command(program, () => container);
      register_contacts_command(program, () => container);
    });

    afterEach(() => {
      stdout.restore();
      process.exitCode = previous;
      vi.restoreAllMocks();
    });

    async function run_status(): Promise<void> {
      await program.parseAsync([workload, 'status', '-m', OWNER_EMAIL], { from: 'user' });
    }

    it('peeks under the resolved object id and prints each row with an overall verdict', async () => {
      peek.mockResolvedValue(
        result_for(workload, [
          { name: names[0], pending_new: 2, pending_removed: 1 },
          { name: names[1], has_backup: false },
        ]),
      );

      await run_status();

      expect(resolve_user).toHaveBeenCalledWith('test-tenant', OWNER_EMAIL, {
        purpose: 'microsoft_365',
      });
      expect(peek).toHaveBeenCalledWith('test-tenant', OWNER_ID);
      const table = stdout.text();
      expect(table).toMatch(new RegExp(`${names[0]}\\s+3 change\\(s\\)\\s+3`));
      expect(table).toMatch(new RegExp(`${names[1]}\\s+never backed up\\s+-`));
      const text = output.join('\n');
      expect(text).toContain('Last backup: 2026-08-01 10:00 (snap-1)');
      expect(text).toContain(
        `Overall: 3 pending change(s), 1 ${noun}(s) never backed up across 2 ${noun}(s)`,
      );
      expect(process.exitCode).toBeUndefined();
    });

    it('says so when every row is up to date, and exits 0', async () => {
      peek.mockResolvedValue(result_for(workload, [{ name: names[0] }, { name: names[1] }]));

      await run_status();

      expect(output.join('\n')).toContain(`${subject} are up to date -- no pending changes.`);
      expect(process.exitCode).toBeUndefined();
    });

    it('marks a count that stopped at the page cap as a lower bound', async () => {
      peek.mockResolvedValue(
        result_for(workload, [
          { name: names[0], pending_new: 250, pending_capped: true },
          { name: names[1], pending_removed: 2 },
        ]),
      );

      await run_status();

      const table = stdout.text();
      expect(table).toMatch(new RegExp(`${names[0]}\\s+250\\+ change\\(s\\)\\s+250\\+`));
      expect(table).toMatch(new RegExp(`${names[1]}\\s+2 change\\(s\\)\\s+2\\s`));
      expect(output.join('\n')).toContain(`Overall: 252+ pending change(s) across 2 ${noun}(s)`);
      expect(process.exitCode).toBeUndefined();
    });

    it('shows an expired checkpoint as a pending full re-read, never as up to date', async () => {
      peek.mockResolvedValue(
        result_for(workload, [
          { name: names[0], pending_new: 40, checkpoint_expired: true },
          { name: names[1] },
        ]),
      );

      await run_status();

      expect(stdout.text()).toMatch(
        new RegExp(`${names[0]}\\s+checkpoint expired, full re-read pending\\s+40`),
      );
      expect(output.join('\n')).toContain(
        `Overall: 40 pending change(s), 1 ${noun}(s) with an expired checkpoint across 2 ${noun}(s)`,
      );
      expect(process.exitCode).toBeUndefined();
    });

    it('warns when the mailbox was never backed up, and exits 0', async () => {
      peek.mockResolvedValue({
        ...result_for(workload, [{ name: names[0], has_backup: false }]),
        last_backup_at: undefined,
        last_snapshot_id: undefined,
      });

      await run_status();

      expect(output.join('\n')).toContain('No previous backup found for this mailbox.');
      expect(process.exitCode).toBeUndefined();
    });

    it('exits 3 when every failed peek was a throttle or an unavailable Graph', async () => {
      peek.mockResolvedValue(
        result_for(workload, [
          { name: names[0], peek_error: THROTTLED },
          { name: names[1], peek_error: UNAVAILABLE },
        ]),
      );

      await run_status();

      const text = output.join('\n');
      expect(text).toContain(`${names[0]}: ${THROTTLED}`);
      expect(text).toContain(`2 ${noun}(s) could not be checked`);
      expect(process.exitCode).toBe(3);
    });

    it('exits 2 when a failed peek was not transient', async () => {
      peek.mockResolvedValue(
        result_for(workload, [{ name: names[0] }, { name: names[1], peek_error: FAILED }]),
      );

      await run_status();

      expect(process.exitCode).toBe(2);
    });

    it('exits 9 and names the key when a newer manifest could not be read', async () => {
      const key = `${workload}/manifests/${OWNER_ID}/damaged.json`;
      peek.mockResolvedValue(
        result_for(workload, [{ name: names[0] }], { unreadable_keys: [key] }),
      );

      await run_status();

      expect(output.join('\n')).toContain(`atlas ${workload} quarantine --key ${key}`);
      expect(process.exitCode).toBe(9);
    });

    it.each([
      ['an auth failure', new AuthError('Graph returned 403')],
      ['an unlicensed mailbox', new MailboxNotLicensedError('no Exchange Online licence')],
    ])('exits 4 on %s', async (_label, error) => {
      peek.mockRejectedValue(error);

      await run_status().catch(handle_fatal_error);

      expect(process.exitCode).toBe(4);
    });
  },
);
