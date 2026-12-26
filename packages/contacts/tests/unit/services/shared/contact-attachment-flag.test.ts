import { describe, expect, it } from 'vitest';

import { has_no_attachment } from '@/services/shared/contact-attachment-flag';

const flagged = (id: string, value: unknown) => ({
  singleValueExtendedProperties: [{ id, value }],
});

describe('has_no_attachment', () => {
  it('reads the flag under the id Graph returns, which differs from the one requested', () => {
    expect(has_no_attachment(flagged('Boolean 0xe1b', 'false'))).toBe(true);
    expect(has_no_attachment(flagged('Boolean 0x0E1B', 'false'))).toBe(true);
    expect(has_no_attachment(flagged('Boolean 0xe1b', 'true'))).toBe(false);
  });

  it('never claims there is none when Graph did not say', () => {
    expect(has_no_attachment({})).toBe(false);
    expect(has_no_attachment(flagged('Boolean 0xe1c', 'false'))).toBe(false);
  });
});
