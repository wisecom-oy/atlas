import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PassThrough } from 'node:stream';
import { prompt_key_passphrases, prompt_new_passphrase } from '@/utils/passphrase-prompt';

const mocks = vi.hoisted(() => ({ read_file_sync: vi.fn() }));
vi.mock('node:fs', async (import_original) => ({
  ...(await import_original<Record<string, unknown>>()),
  readFileSync: mocks.read_file_sync,
}));

const original_stdin = Object.getOwnPropertyDescriptor(process, 'stdin');
const original_write = process.stdout.write;

/** What the fake terminal printed, and the answers it types once each prompt appears. */
let printed: string;
let answers: string[];
let terminal: PassThrough & { isTTY?: boolean; setRawMode?: (mode: boolean) => void };

/** A fake terminal: a TTY stdin that types the next answer whenever a prompt is printed. */
function use_terminal(...typed: string[]): void {
  answers = [...typed];
  terminal = new PassThrough();
  terminal.isTTY = true;
  terminal.setRawMode = vi.fn();
  Object.defineProperty(process, 'stdin', { value: terminal, configurable: true });
  process.stdout.write = ((chunk: string | Uint8Array, ...rest: unknown[]): boolean => {
    const text = String(chunk);
    printed += text;
    if (text.endsWith('passphrase: ') && answers.length > 0) {
      const answer = answers.shift()!;
      setImmediate(() => terminal.write(`${answer}\r`));
    }
    const callback = rest.find((arg) => typeof arg === 'function') as (() => void) | undefined;
    callback?.();
    return true;
  }) as typeof process.stdout.write;
}

/** Non-interactive stdin: what a pipe, a cron job or `< file` delivers. */
function use_pipe(content: string): void {
  Object.defineProperty(process, 'stdin', {
    value: Object.assign(new PassThrough(), { isTTY: false }),
    configurable: true,
  });
  mocks.read_file_sync.mockReturnValue(content);
}

beforeEach(() => {
  vi.clearAllMocks();
  printed = '';
});

afterEach(() => {
  process.stdout.write = original_write;
  if (original_stdin) Object.defineProperty(process, 'stdin', original_stdin);
});

describe('prompt_new_passphrase on a terminal', () => {
  it('asks twice and returns the passphrase without echoing it', async () => {
    use_terminal('FAKE new value ', 'FAKE new value ');

    const passphrase = await prompt_new_passphrase();

    expect(passphrase).toBe('FAKE new value ');
    expect(printed).toContain('New passphrase: ');
    expect(printed).toContain('Repeat the new passphrase: ');
    expect(printed).not.toContain('FAKE');
    expect(terminal.setRawMode).toHaveBeenLastCalledWith(false);
  });

  it('refuses two answers that differ', async () => {
    use_terminal('FAKE-one', 'FAKE-two');

    await expect(prompt_new_passphrase()).rejects.toThrow(
      'The two passphrases do not match; nothing was changed.',
    );
  });

  it('refuses an empty answer before asking for the repeat', async () => {
    use_terminal('');

    await expect(prompt_new_passphrase()).rejects.toThrow('The passphrase cannot be empty.');
    expect(printed).not.toContain('Repeat');
  });
});

describe('prompt_key_passphrases on a terminal', () => {
  it('asks for the old passphrase once and the new one twice', async () => {
    use_terminal('FAKE-old', 'FAKE-new', 'FAKE-new');

    const typed = await prompt_key_passphrases({ old: true, new: true });

    expect(typed).toEqual({ old: 'FAKE-old', new: 'FAKE-new' });
    expect(printed.match(/Old passphrase: /g)).toHaveLength(1);
    expect(mocks.read_file_sync).not.toHaveBeenCalled();
  });

  it('refuses an empty old passphrase', async () => {
    use_terminal('');

    await expect(prompt_key_passphrases({ old: true, new: false })).rejects.toThrow(
      'The old passphrase cannot be empty.',
    );
  });
});

describe('piped passphrases', () => {
  it('reads a new passphrase from stdin whole, dropping only the final newline', async () => {
    use_pipe('FAKE piped value \n');

    expect(await prompt_new_passphrase()).toBe('FAKE piped value ');
    expect(mocks.read_file_sync).toHaveBeenCalledWith(0, 'utf-8');
  });

  it('refuses empty stdin for a new passphrase', async () => {
    use_pipe('\n');

    await expect(prompt_new_passphrase()).rejects.toThrow('No passphrase on stdin.');
  });

  it('refuses empty stdin for an old passphrase', async () => {
    use_pipe('');

    await expect(prompt_key_passphrases({ old: true, new: false })).rejects.toThrow(
      'No old passphrase on stdin.',
    );
  });

  it('reads only the new passphrase when only --new-passphrase is given', async () => {
    use_pipe('FAKE-new-only\n');

    expect(await prompt_key_passphrases({ old: false, new: true })).toEqual({
      new: 'FAKE-new-only',
    });
  });
});
