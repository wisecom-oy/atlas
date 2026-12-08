import { describe, it, expect } from 'vitest';
import { parse_prune_cutoff } from '@/domain/shared/prune-cutoff';

const NOW = new Date('2026-06-01T12:00:00Z');

describe('parse_prune_cutoff', () => {
  it.each([
    ['90d', '2026-03-03T12:00:00.000Z'],
    ['2w', '2026-05-18T12:00:00.000Z'],
    ['36h', '2026-05-31T00:00:00.000Z'],
    ['2026-03-01', '2026-03-01T00:00:00.000Z'],
    ['2026-03-01T08:30:00Z', '2026-03-01T08:30:00.000Z'],
  ])('reads %s as %s', (value, expected) => {
    expect(parse_prune_cutoff(value, NOW)?.toISOString()).toBe(expected);
  });

  it.each(['last spring', '90', '90 days', '2026-13-45', ''])('refuses %s', (value) => {
    expect(parse_prune_cutoff(value, NOW)).toBeUndefined();
  });
});
