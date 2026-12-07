import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { Container } from 'inversify';
import { Command } from 'commander';
import {
  CALENDAR_RESTORE_USE_CASE_TOKEN,
  CONTACTS_RESTORE_USE_CASE_TOKEN,
  USER_IDENTITY_RESOLVER_TOKEN,
} from '@wisecom/atlas-types';
import { ATLAS_CONFIG_TOKEN } from '@wisecom/atlas-core';
import { register_calendar_command } from '@/commands/calendar/calendar.command';
import { register_contacts_command } from '@/commands/contacts/contacts.command';

/** Issue #1011: `--event` and `--contact` restore selected items and report the unmatched ones. */
interface Case {
  readonly name: string;
  readonly token: symbol;
  readonly method: string;
  readonly argv: string[];
  readonly flag: string;
  readonly option: string;
  readonly unmatched_field: string;
  readonly result: Record<string, unknown>;
}

const cases: Case[] = [
  {
    name: 'calendar restore',
    token: CALENDAR_RESTORE_USE_CASE_TOKEN,
    method: 'restore_calendar',
    argv: ['calendar', 'restore', '-m', 'john.doe@example.com', '-s', 'cal-snap-1'],
    flag: '--event',
    option: 'event_ids',
    unmatched_field: 'unmatched_event_ids',
    result: { snapshot_id: 'cal-snap-1', events_restored: 1, events_skipped: 0 },
  },
  {
    name: 'contacts restore',
    token: CONTACTS_RESTORE_USE_CASE_TOKEN,
    method: 'restore_contacts',
    argv: ['contacts', 'restore', '-m', 'john.doe@example.com', '-s', 'ct-snap-1'],
    flag: '--contact',
    option: 'contact_ids',
    unmatched_field: 'unmatched_contact_ids',
    result: { snapshot_id: 'ct-snap-1', contacts_restored: 1, contacts_skipped: 0 },
  },
];

function build_program(test_case: Case, run: Mock): Command {
  const container = new Container();
  container.bind(test_case.token).toConstantValue({ [test_case.method]: run });
  container.bind(ATLAS_CONFIG_TOKEN).toConstantValue({ tenant_id: 'tenant-1' });
  container.bind(USER_IDENTITY_RESOLVER_TOKEN).toConstantValue({
    resolve_user: vi.fn().mockResolvedValue({ object_id: 'owner-1', display_name: 'John Doe' }),
  });
  const program = new Command();
  register_calendar_command(program, () => container);
  register_contacts_command(program, () => container);
  return program;
}

describe.each(cases)('$name item selection (issue #1011)', (test_case) => {
  let previous: typeof process.exitCode;
  let errors: string[];

  beforeEach(() => {
    previous = process.exitCode;
    process.exitCode = undefined;
    errors = [];
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      errors.push(args.join(' '));
    });
  });

  afterEach(() => {
    process.exitCode = previous;
    vi.restoreAllMocks();
  });

  /** Runs the command with `extra` arguments against a service returning `result`. */
  async function run_with(extra: string[], result: Record<string, unknown>): Promise<Mock> {
    const service = vi.fn().mockResolvedValue({ errors: [], interrupted: false, ...result });
    await build_program(test_case, service).parseAsync([...test_case.argv, ...extra], {
      from: 'user',
    });
    return service;
  }

  it('passes every repeated flag value to the service in order', async () => {
    const service = await run_with(
      [test_case.flag, 'id-1', test_case.flag, 'id-2'],
      test_case.result,
    );

    expect(service.mock.calls[0]![2]).toMatchObject({ [test_case.option]: ['id-1', 'id-2'] });
    expect(process.exitCode).toBeUndefined();
  });

  it('sends no selection without the flag, so the whole snapshot is restored', async () => {
    const service = await run_with([], test_case.result);

    expect(service.mock.calls[0]![2]).not.toHaveProperty(test_case.option);
  });

  it('names each unmatched ID and exits partial', async () => {
    await run_with([test_case.flag, 'id-1', test_case.flag, 'id-missing'], {
      ...test_case.result,
      [test_case.unmatched_field]: ['id-missing'],
    });

    expect(errors.some((line) => line.includes('"id-missing" is not in the snapshot'))).toBe(true);
    expect(process.exitCode).toBe(2);
  });
});
