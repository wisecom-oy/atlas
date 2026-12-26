/**
 * Issue #1167. A mail folder create is sent once, so one 503, 504 or connection reset failed the
 * folder and every message in it. When Exchange had committed the create, each later attempt at the
 * same folder was refused with `ErrorFolderExists`, so its subfolders were lost too.
 */
import 'reflect-metadata';
import type { Client } from '@microsoft/microsoft-graph-client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthError, CreateOutcomeUnknownError } from '@wisecom/atlas-types';
import { run_with_abort_signal } from '@wisecom/atlas-core/services/shared/graph-traffic/graph-request-context';
import {
  graph_error,
  stub_graph_client,
  type GraphCall,
} from '@wisecom/atlas-types/testing/graph-traffic/stub-graph-client';
import { GraphRestoreConnector } from '@/adapters/graph-restore-connector.adapter';

vi.mock('@wisecom/atlas-core/utils/logger', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const MAILBOX = { tenant_id: 't', mailbox_id: 'user@example.com' };
const PARENT = 'restore-root';

/** What happens to one create: Exchange stores the folder or not, then the answer fails. */
interface CreateFault {
  readonly stored: boolean;
  readonly error: Error;
}

const reset = (): Error => Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });

/**
 * A parent folder that holds `existing` and refuses a second folder of the same name as Exchange
 * does. The nth create meets the nth of `faults`; `read_error` fails every listing.
 */
function mailbox_with(options: {
  faults?: readonly (CreateFault | undefined)[];
  existing?: readonly string[];
  read_error?: Error;
}) {
  const folders = (options.existing ?? []).map((name, i) => ({
    id: `old-${i}`,
    displayName: name,
  }));
  let creates = 0;
  const graph = stub_graph_client((call: GraphCall) => {
    if (call.method === 'get') {
      if (options.read_error) throw options.read_error;
      return { value: [...folders] };
    }
    const fault = options.faults?.[creates++];
    if (fault && !fault.stored) throw fault.error;
    const name = (call.body as { displayName: string }).displayName;
    if (folders.some((f) => f.displayName.toLowerCase() === name.toLowerCase())) {
      throw graph_error(
        409,
        'ErrorFolderExists',
        'A folder with the specified name already exists.',
      );
    }
    const folder = { id: `new-${creates}`, displayName: name };
    folders.push(folder);
    if (fault) throw fault.error;
    return folder;
  });
  const connector = new GraphRestoreConnector(graph.client as unknown as Client);
  const count = (method: string): number => graph.calls.filter((c) => c.method === method).length;
  return { connector, folders, creates: () => count('post'), reads: () => count('get') };
}

/** Creates one folder and settles it, through any retry wait of the reads. */
async function create(connector: GraphRestoreConnector, name = 'Projects', parent?: string) {
  const outcome = connector.create_mail_folder(MAILBOX, name, parent).catch((e: unknown) => e);
  await vi.advanceTimersByTimeAsync(3_600_000);
  return outcome;
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('GraphRestoreConnector folder create after one failure (issue #1167)', () => {
  const failures: [string, () => Error][] = [
    ['503', () => graph_error(503, 'ServiceUnavailable')],
    ['504', () => graph_error(504, 'GatewayTimeout')],
    ['connection reset', reset],
  ];

  it.each(failures)('uses the folder a %s hid the creation of', async (_label, error) => {
    const { connector, folders, creates } = mailbox_with({
      faults: [{ stored: true, error: error() }],
    });

    expect(await create(connector, 'Projects', PARENT)).toMatchObject({
      folder_id: 'new-1',
      display_name: 'Projects',
      parent_folder_id: PARENT,
    });
    expect(folders).toHaveLength(1);
    expect(creates()).toBe(1);
  });

  it.each(failures)('creates the folder once more when a %s created none', async (_l, error) => {
    const { connector, folders, creates } = mailbox_with({
      faults: [{ stored: false, error: error() }],
    });

    expect(await create(connector, 'Projects', PARENT)).toMatchObject({ folder_id: 'new-2' });
    expect(folders).toHaveLength(1);
    expect(creates()).toBe(2);
  });

  it('recovers the restore root at the top of the mailbox the same way', async () => {
    const { connector, folders } = mailbox_with({
      faults: [{ stored: true, error: graph_error(504, 'GatewayTimeout') }],
    });

    expect(await create(connector, 'Restore-2026')).toMatchObject({ folder_id: 'new-1' });
    expect(folders).toHaveLength(1);
  });

  it('uses the folder that already exists under a parent, whatever its case', async () => {
    const { connector, folders } = mailbox_with({ existing: ['PROJECTS'] });

    expect(await create(connector, 'Projects', PARENT)).toMatchObject({ folder_id: 'old-0' });
    expect(folders).toHaveLength(1);
  });
});

describe('GraphRestoreConnector folder create that cannot recover (issue #1167)', () => {
  it('stops after two creates and reports the last failure', async () => {
    const fault = { stored: false, error: graph_error(503, 'ServiceUnavailable') };
    const { connector, creates, reads } = mailbox_with({ faults: [fault, fault, fault] });

    expect(await create(connector, 'Projects', PARENT)).toBeInstanceOf(CreateOutcomeUnknownError);
    expect(creates()).toBe(2);
    expect(reads()).toBe(2);
  });

  it('does not take over a top-level folder it did not create', async () => {
    const { connector, reads } = mailbox_with({ existing: ['Restore-2026'] });

    expect(await create(connector, 'Restore-2026')).toMatchObject({ code: 'ErrorFolderExists' });
    expect(reads()).toBe(0);
  });

  it('neither looks up nor repeats a create Graph refused', async () => {
    const { connector, creates, reads } = mailbox_with({
      faults: [{ stored: false, error: graph_error(400, 'ErrorInvalidRequest') }],
    });

    expect(await create(connector, 'Projects', PARENT)).toMatchObject({ statusCode: 400 });
    expect([creates(), reads()]).toEqual([1, 0]);
  });

  it('reports the create, not the lookup, when the lookup fails too', async () => {
    const { connector, creates } = mailbox_with({
      faults: [{ stored: true, error: graph_error(504, 'GatewayTimeout') }],
      read_error: graph_error(404, 'ErrorItemNotFound'),
    });

    expect(await create(connector, 'Projects', PARENT)).toBeInstanceOf(CreateOutcomeUnknownError);
    expect(creates()).toBe(1);
  });

  it('passes on a lookup refusal that ends the whole restore', async () => {
    const { connector } = mailbox_with({
      faults: [{ stored: true, error: graph_error(504, 'GatewayTimeout') }],
      read_error: graph_error(403, 'ErrorAccessDenied'),
    });

    expect(await create(connector, 'Projects', PARENT)).toBeInstanceOf(AuthError);
  });

  it('neither looks up nor creates again once the run is cancelled', async () => {
    const controller = new AbortController();
    const interrupt = new Error('Run interrupted by Ctrl+C');
    const graph = stub_graph_client(() => {
      controller.abort(interrupt);
      throw graph_error(503, 'ServiceUnavailable');
    });
    const connector = new GraphRestoreConnector(graph.client as unknown as Client);

    const outcome = await run_with_abort_signal(controller.signal, () =>
      create(connector, 'Projects', PARENT),
    );

    expect(outcome).toBe(interrupt);
    expect(graph.calls.map((call) => call.method)).toEqual(['post']);
  });
});
