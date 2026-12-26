import { describe, expect, it } from 'vitest';
import { parse_mime_envelope, parse_mime_message } from '@/services/shared/mime-message-parser';

/**
 * Backed-up mail holds address headers no current client would write. A restore must keep the
 * address in them. nodemailer 11, which mailparser uses from 3.15.8, reads each of these with an
 * empty address instead, so an update of either package has to keep this file passing.
 */
const MALFORMED_ADDRESSES = [
  { form: 'a name after the address', header: '<jane.roe@example.com> Jane' },
  { form: 'a fully quoted address', header: '"jane.roe@example.com"' },
  { form: 'a repeated address', header: "'jane.roe@example.com' <jane.roe@example.com>" },
  { form: 'an unclosed comment', header: 'jane.roe@example.com (Jane' },
  { form: 'a missing opening bracket', header: 'Jane jane.roe@example.com>' },
  { form: 'an @ in the display name', header: 'Jane@Work <jane.roe@example.com>' },
  {
    form: 'a mailto: prefix',
    header: 'Jane <mailto:jane.roe@example.com>',
    address: 'mailto:jane.roe@example.com',
  },
  {
    form: 'a legacy Exchange address',
    header: 'Jane </O=EXAMPLE/OU=SITE/CN=RECIPIENTS/CN=JANE>',
    address: '/O=EXAMPLE/OU=SITE/CN=RECIPIENTS/CN=JANE',
  },
];

function build_mime(header: string): Buffer {
  return Buffer.from(`From: ${header}\r\nTo: ${header}\r\nCc: ${header}\r\n\r\nbody`);
}

describe('malformed address headers', () => {
  it.each(MALFORMED_ADDRESSES)('keeps the address with $form', async ({ header, address }) => {
    const expected = address ?? 'jane.roe@example.com';
    const mime = build_mime(header);

    const message = await parse_mime_message(mime);
    const envelope = await parse_mime_envelope(mime);

    expect(message.from?.address).toBe(expected);
    expect(message.to.map((to) => to.address)).toEqual([expected]);
    expect(message.cc.map((cc) => cc.address)).toEqual([expected]);
    expect(envelope.from?.address).toBe(expected);
  });
});
