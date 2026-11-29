import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { UnreadableStateError } from '@wisecom/atlas-types';
import { logger } from '@wisecom/atlas-core';
import { EXIT_CONTENT_UNREADABLE } from '@/command-unreadable-objects';
import { handle_fatal_error } from '@/fatal-error';

/** Issue #991: a damaged state object is reported as sync state, with the repair where one exists. */

const KEY = '_meta/outlook-cursors/owner-1.json';

describe('a fatal UnreadableStateError', () => {
  let previous: typeof process.exitCode;
  let errors: string[];

  beforeEach(() => {
    previous = process.exitCode;
    process.exitCode = undefined;
    errors = [];
    vi.spyOn(logger, 'error').mockImplementation((message: string) => {
      errors.push(message);
    });
  });

  afterEach(() => {
    process.exitCode = previous;
    vi.restoreAllMocks();
  });

  it('keeps exit 9, says it is not backup data, and names --full when a full backup rebuilds it', () => {
    handle_fatal_error(
      new UnreadableStateError(`The state object at ${KEY} is corrupt or tampered`, KEY, {
        rebuilt_by_full_backup: true,
      }),
    );

    const output = errors.join('\n');
    expect(process.exitCode).toBe(EXIT_CONTENT_UNREADABLE);
    expect(output).toContain(`${KEY} is sync state`);
    expect(output).toContain('It is not backup data');
    expect(output).toContain('Run the backup with --full');
    // Sync state is not quarantined; there is no command to print for it.
    expect(output).not.toContain('quarantine');
  });

  it('does not offer --full where a full backup reads the object too', () => {
    handle_fatal_error(new UnreadableStateError('The state object is corrupt', KEY));

    const output = errors.join('\n');
    expect(output).toContain(`${KEY} is sync state`);
    expect(output).not.toContain('--full');
  });
});
