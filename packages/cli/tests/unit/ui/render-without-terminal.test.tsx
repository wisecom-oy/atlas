import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Box } from 'ink';

/**
 * Issue #804: with stdout piped and COLUMNS unset, Ink took its width from stderr or the
 * controlling terminal. One that reports a single column, as some schedulers and wrappers do,
 * rendered the title one character per line and cut every value to its first character.
 */

const SITE_URL =
  'https://contoso.sharepoint.com/sites/ExampleLongSiteName/Shared%20Documents/Archive';

/** Each character takes two terminal columns, so the row is wider than its length. */
const WIDE_NAME = '資料'.repeat(11);

type StreamField = 'columns' | 'rows' | 'isTTY';

/** Overrides one field of a process stream and returns the function that restores it. */
function override(
  stream: NodeJS.WriteStream,
  field: StreamField,
  value: number | boolean | undefined,
): () => void {
  const original = Object.getOwnPropertyDescriptor(stream, field);
  Object.defineProperty(stream, field, { value, configurable: true });
  return () => {
    if (original) Object.defineProperty(stream, field, original);
    else Reflect.deleteProperty(stream, field);
  };
}

/** Renders the views a command prints, with a freshly loaded width override, as printed lines. */
async function print_command_output(): Promise<string[]> {
  vi.resetModules();
  const { render_static_view } = await import('@/ui/render');
  const { Banner } = await import('@/ui/components/banner');
  const { DataTable } = await import('@/ui/components/data-table');
  const { KeyValueList } = await import('@/ui/components/key-value-list');
  const written: string[] = [];
  const write = vi.spyOn(process.stdout, 'write').mockImplementation((chunk, ...rest) => {
    written.push(String(chunk));
    // Ink waits for the write callback before the view counts as flushed.
    for (const arg of rest) if (typeof arg === 'function') arg();
    return true;
  });
  try {
    await render_static_view(
      <Box flexDirection="column">
        <Banner title="Atlas · Storage Check" />
        <KeyValueList items={[{ label: 'Bucket class', value: 'lock-capable' }]} />
        <DataTable
          columns={[
            { key: 'name', header: 'Name' },
            { key: 'url', header: 'Url' },
            { key: 'files', header: 'Files', align: 'right' },
          ]}
          rows={[
            { name: 'Example Long Site Name', url: SITE_URL, files: 1234 },
            { name: WIDE_NAME, url: SITE_URL, files: 5678 },
          ]}
        />
      </Box>,
    );
  } finally {
    write.mockRestore();
  }
  // Ink styles text when the test runner enables colour; only the layout matters here.
  return written
    .join('')
    .replace(/\u001B\[[0-9;?]*[a-zA-Z]/g, '')
    .split('\n');
}

describe('command output with no terminal width (issue #804)', () => {
  let restore: Array<() => void> = [];

  beforeEach(() => {
    vi.stubEnv('COLUMNS', undefined);
    restore = [
      override(process.stdout, 'isTTY', false),
      override(process.stdout, 'columns', undefined),
      override(process.stdout, 'rows', undefined),
      override(process.stderr, 'columns', 1),
      override(process.stderr, 'rows', 24),
    ];
  });

  afterEach(() => {
    for (const undo of restore) undo();
    vi.unstubAllEnvs();
  });

  it('prints the title on one line and every value in full', async () => {
    const lines = await print_command_output();

    expect(lines).toContain('│  Atlas · Storage Check  │');
    expect(lines).toContain('Bucket class: lock-capable');
    expect(lines.join('\n')).not.toContain('~');
    const row = lines.find((line) => line.includes(SITE_URL));
    expect(row).toMatch(/^Example Long Site Name {2}https:.*Archive {3}1234$/);
    const wide_row = lines.find((line) => line.startsWith(WIDE_NAME));
    expect(wide_row).toMatch(/Archive {3}5678$/);
  });

  it('fits a table to COLUMNS when it is set', async () => {
    vi.stubEnv('COLUMNS', '60');

    const lines = await print_command_output();

    expect(lines).toContain('│  Atlas · Storage Check  │');
    expect(Math.max(...lines.map((line) => line.length))).toBeLessThanOrEqual(60);
    expect(lines.join('\n')).toContain('~');
  });
});
