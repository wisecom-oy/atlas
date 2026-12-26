import { describe, expect, it } from 'vitest';
import {
  link_onto,
  run_covers_chain,
} from '@/services/shared/snapshot-manifests/snapshot-chain-link';

describe('run_covers_chain (issue #1217)', () => {
  it.each([
    { run: ['*'], chain: undefined, covers: true },
    { run: ['folder:Inbox'], chain: undefined, covers: false },
    { run: ['*'], chain: ['*', 'folder:Inbox'], covers: true },
    { run: ['folder:Inbox'], chain: ['folder:Inbox'], covers: true },
    { run: ['folder:Inbox'], chain: ['folder:Inbox', 'folder:Sent'], covers: false },
    { run: ['folder:Inbox'], chain: ['*'], covers: false },
    { run: ['*'], chain: ['*', 'junk'], covers: false },
    { run: ['*', 'junk'], chain: ['*', 'junk'], covers: true },
  ])('$run over a chain of $chain: $covers', ({ run, chain, covers }) => {
    expect(run_covers_chain(run, chain)).toBe(covers);
  });
});

describe('link_onto (issue #1217)', () => {
  it('adds the run to what the chain captured, and records nothing on top of an unknown', () => {
    expect(link_onto('a', ['*'], ['folder:Inbox'])).toEqual({
      builds_on: 'a',
      captured_scopes: ['*', 'folder:Inbox'],
    });
    expect(link_onto('a', undefined, ['*'])).toEqual({ builds_on: 'a' });
  });
});
