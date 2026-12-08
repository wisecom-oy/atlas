import { stripVTControlCharacters } from 'node:util';

/** What a test reads back from {@link capture_stdout}. */
export interface CapturedStdout {
  /** Everything written to stdout since the capture began, with ANSI control sequences removed. */
  text(): string;
  /** Puts the original `process.stdout` write and width back, for `afterEach`. */
  restore(): void;
}

/**
 * Records what a command writes to `process.stdout`, Ink frames included, and keeps it out of the
 * test output. The write callback is still called, because Ink waits for it before a render
 * settles and a swallowed callback stalls the unmount.
 *
 * `columns` sets the terminal width Ink and `DataTable` lay out against, so a test can read a long
 * cell whole instead of the truncated form an 80-column fallback would print.
 */
export function capture_stdout(options: { columns?: number } = {}): CapturedStdout {
  const original_write = process.stdout.write;
  const original_columns = Object.getOwnPropertyDescriptor(process.stdout, 'columns');
  const chunks: string[] = [];
  process.stdout.write = (chunk: unknown, ...rest: unknown[]): boolean => {
    chunks.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk as Uint8Array).toString());
    const callback = rest.find((arg) => typeof arg === 'function') as (() => void) | undefined;
    callback?.();
    return true;
  };
  if (options.columns !== undefined) {
    Object.defineProperty(process.stdout, 'columns', {
      value: options.columns,
      configurable: true,
    });
  }
  return {
    text: (): string => stripVTControlCharacters(chunks.join('')),
    restore: (): void => {
      process.stdout.write = original_write;
      if (original_columns) Object.defineProperty(process.stdout, 'columns', original_columns);
      else delete (process.stdout as { columns?: number }).columns;
    },
  };
}
