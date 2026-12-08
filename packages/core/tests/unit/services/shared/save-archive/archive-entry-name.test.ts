import { describe, expect, it } from 'vitest';
import { readable_archive_name } from '@/services/shared/save-archive/archive-entry-name';

describe('readable_archive_name', () => {
  it('keeps letters and digits of any script and replaces everything else with a dash', () => {
    expect(readable_archive_name('Äijälä & Søn: Q3/Q4 ..', 'id-1', 'item')).toMatch(
      /^Äijälä-Søn-Q3-Q4-[0-9a-f]{8}$/,
    );
  });

  it('cannot produce a path separator or a dot segment', () => {
    const name = readable_archive_name('../../etc/passwd\\..', 'id-1', 'item');
    expect(name).not.toMatch(/[/\\]|\.\./);
  });

  it('tells apart IDs that share a long common prefix', () => {
    const prefix = 'AAMkADAwATM0MDAAMS1hYjQ2LTI0ZjYtMDACLTAwCgBGAAAD';
    expect(readable_archive_name('Same', `${prefix}1`, 'item')).not.toBe(
      readable_archive_name('Same', `${prefix}2`, 'item'),
    );
  });

  it('uses the fallback for a name with no letters or digits', () => {
    expect(readable_archive_name('  ', 'id-1', 'contact')).toMatch(/^contact-[0-9a-f]{8}$/);
    expect(readable_archive_name(undefined, 'id-1', 'contact')).toMatch(/^contact-[0-9a-f]{8}$/);
  });

  it('caps a long name by character, never cutting one in half', () => {
    const name = readable_archive_name('𝒜'.repeat(100), 'id-1', 'item');
    expect(Array.from(name.split('-')[0] ?? '')).toHaveLength(60);
    expect(name.isWellFormed()).toBe(true);
  });
});
