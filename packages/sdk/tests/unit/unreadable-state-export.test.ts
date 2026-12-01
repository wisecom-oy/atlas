import { describe, expect, it } from 'vitest';
import { UnreadableContentError } from '@wisecom/atlas-types';
import { UnreadableObjectsError, UnreadableStateError } from '@/index';

/** Issue #991: a host can catch damaged sync state by class, separately from damaged backup data. */
describe('UnreadableStateError from the SDK entry point', () => {
  it('is exported, keeps the content-unreadable code, and is not a damaged-object error', () => {
    const err = new UnreadableStateError(
      'The state object is corrupt',
      'contacts/_meta/m/delta.json',
      {
        rebuilt_by_full_backup: true,
      },
    );

    expect(err).toBeInstanceOf(UnreadableContentError);
    expect(err).not.toBeInstanceOf(UnreadableObjectsError);
    expect(err.code).toBe('ATLAS_CONTENT_UNREADABLE');
    expect(err.name).toBe('UnreadableStateError');
    expect(err).toMatchObject({
      key: 'contacts/_meta/m/delta.json',
      unreadable_keys: ['contacts/_meta/m/delta.json'],
      rebuilt_by_full_backup: true,
    });
  });
});
