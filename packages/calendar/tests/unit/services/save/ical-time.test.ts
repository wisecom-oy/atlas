import { describe, expect, it } from 'vitest';
import {
  epoch_to_local,
  format_ical_local,
  format_utc_offset,
  local_to_epoch,
  resolve_iana_zone,
  zone_offset_minutes,
} from '@/services/save/ical-time';

describe('resolve_iana_zone', () => {
  it('maps a Windows zone name through the CLDR table', () => {
    expect(resolve_iana_zone('W. Europe Standard Time')).toBe('Europe/Berlin');
    expect(resolve_iana_zone('Pacific Standard Time')).toBe('America/Los_Angeles');
  });

  it('keeps an IANA name as it is', () => {
    expect(resolve_iana_zone('Europe/Helsinki')).toBe('Europe/Helsinki');
  });

  it('resolves nothing for a custom zone or an inherited object key', () => {
    expect(resolve_iana_zone('tzone://Microsoft/Custom')).toBeUndefined();
    expect(resolve_iana_zone('constructor')).toBeUndefined();
  });
});

describe('zone arithmetic', () => {
  it('reads the offset on either side of a daylight saving change', () => {
    expect(zone_offset_minutes('Europe/Helsinki', Date.UTC(2026, 0, 15))).toBe(120);
    expect(zone_offset_minutes('Europe/Helsinki', Date.UTC(2026, 6, 15))).toBe(180);
    expect(zone_offset_minutes('America/St_Johns', Date.UTC(2026, 0, 15))).toBe(-210);
  });

  it('converts a wall-clock time to the instant it names and back', () => {
    const local = { year: 2026, month: 10, day: 27, hour: 16, minute: 0, second: 0 };
    const epoch = local_to_epoch('Europe/Helsinki', local);
    expect(new Date(epoch).toISOString()).toBe('2026-10-27T14:00:00.000Z');
    expect(format_ical_local(epoch_to_local('Europe/Helsinki', epoch))).toBe('20261027T160000');
  });

  it('formats a UTC offset with sign, hours and minutes', () => {
    expect(format_utc_offset(180)).toBe('+0300');
    expect(format_utc_offset(-210)).toBe('-0330');
    expect(format_utc_offset(0)).toBe('+0000');
  });
});
