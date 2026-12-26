import { inspect } from 'node:util';
import { describe, expect, it } from 'vitest';
import { UnreadableObjectsError } from '@/errors/atlas-errors';

const KEY = 'manifests/owner/snapshot-2.json';
const ROWS = [{ snapshot_id: 'snapshot-1', site_name: 'Private site name' }];

describe('UnreadableObjectsError partial_result (issue #1146)', () => {
  it('stays readable and out of anything that prints the error', () => {
    const error = new UnreadableObjectsError('1 stored object(s) could not be read', [KEY], {
      partial_result: ROWS,
    });

    expect(error.partial_result).toBe(ROWS);
    expect(Object.keys(error)).not.toContain('partial_result');
    expect(JSON.stringify(error)).not.toContain('Private site name');
    expect(inspect(error)).not.toContain('Private site name');
    expect(inspect(error)).toContain(KEY);
  });

  it('stays out of the output when the error is the cause of another', () => {
    const cause = new UnreadableObjectsError('unreadable', [KEY], { partial_result: ROWS });

    expect(inspect(new Error('listing failed', { cause }))).not.toContain('Private site name');
  });

  it('reads as undefined when nothing could be read', () => {
    expect(new UnreadableObjectsError('unreadable', [KEY]).partial_result).toBeUndefined();
  });
});
