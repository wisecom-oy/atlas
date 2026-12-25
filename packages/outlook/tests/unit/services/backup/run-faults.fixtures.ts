import { GraphUnavailableError, type SyncOptions } from '@wisecom/atlas-types';
import type { RequestGate } from './simulated-mailbox.fixtures';

export function graph_error(status: number): Error {
  return Object.assign(new Error(`HTTP ${status}`), { statusCode: status });
}

/** How one request goes wrong, and what the rest of the run then sees. */
export interface Fault {
  readonly name: string;
  /** The options and gate of a run whose request number `at` meets the fault. */
  readonly arm: (at: number) => { options: SyncOptions; gate: RequestGate };
}

function failing_once(name: string, make_error: () => Error): Fault {
  return {
    name,
    arm: (at) => {
      let count = 0;
      const gate = (): void => {
        if (++count === at) throw make_error();
      };
      return { options: {}, gate };
    },
  };
}

export const FAULTS: readonly Fault[] = [
  failing_once('a 404', () => graph_error(404)),
  failing_once('a 400', () => graph_error(400)),
  failing_once('a 403', () => graph_error(403)),
  failing_once(
    'a Graph outage',
    () => new GraphUnavailableError('down', { retries: 12, elapsed_ms: 0 }),
  ),
  {
    name: 'a kill',
    arm: (at) => {
      let count = 0;
      const gate = (): void => {
        if (++count >= at) throw new Error('process is gone');
      };
      return { options: {}, gate };
    },
  },
  {
    name: 'a graceful stop',
    arm: (at) => {
      let count = 0;
      const gate = (): void => void ++count;
      return { options: { should_interrupt: () => count >= at }, gate };
    },
  },
];
