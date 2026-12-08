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
    ['2026-03-01T08:30:00.250+02:00', '2026-03-01T06:30:00.250Z'],
    ['2026-03-01T08:30:00.123456+00:00', '2026-03-01T08:30:00.123Z'],
    ['  2026-03-01  ', '2026-03-01T00:00:00.000Z'],
    ['0d', '2026-06-01T12:00:00.000Z'],
  ])('reads %s as %s', (value, expected) => {
    expect(parse_prune_cutoff(value, NOW)?.toISOString()).toBe(expected);
  });

  it.each([
    'last spring',
    '90',
    '90 days',
    '2026-13-45',
    '',
    '2026-02-30',
    '2026-03-01 GMT+5',
    '2026-03-01 12:00',
    'Dec 1 2026',
    '99999999999999d',
  ])('refuses %s', (value) => {
    expect(parse_prune_cutoff(value, NOW)).toBeUndefined();
  });
});
