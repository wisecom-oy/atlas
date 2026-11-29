import { describe, expect, it } from 'vitest';
import { build_contact_vcard } from '@/services/save/contact-vcard';
import { detect_photo_format } from '@/services/save/contact-photo-format';

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);

/** The vCard's logical lines, unfolded. */
function lines_of(vcard: string): string[] {
  return vcard
    .replace(/\r\n /g, '')
    .split('\r\n')
    .filter((line) => line !== '');
}

const CONTACT = {
  id: 'contact-1',
  displayName: 'Ada Lovelace',
  givenName: 'Ada',
  surname: 'Lovelace',
  middleName: 'King',
  title: 'Countess',
  companyName: 'Analytical, Engines; Ltd',
  department: 'R&D',
  jobTitle: 'Programmer',
  emailAddresses: [
    { name: 'Ada', address: 'ada@example.com' },
    { name: 'Ada home', address: 'ada@example.org' },
  ],
  mobilePhone: '+358 40 000 0000',
  businessPhones: ['+358 9 000 0000'],
  homePhones: [],
  businessAddress: {
    street: 'Street 1',
    city: 'Helsinki',
    postalCode: '00100',
    countryOrRegion: 'Finland',
  },
  homeAddress: {},
  birthday: '1815-12-10T11:59:00Z',
  personalNotes: 'First line\nSecond, with comma',
  categories: ['VIP', 'Math'],
  imAddresses: ['sip:ada@example.com', 'ada-chat'],
  lastModifiedDateTime: '2026-01-02T03:04:05Z',
};

describe('build_contact_vcard', () => {
  it('maps the contact to vCard 3.0 properties, escaping text values', () => {
    const lines = lines_of(build_contact_vcard(CONTACT, undefined));

    expect(lines[0]).toBe('BEGIN:VCARD');
    expect(lines[1]).toBe('VERSION:3.0');
    expect(lines.at(-1)).toBe('END:VCARD');
    expect(lines).toEqual(
      expect.arrayContaining([
        'N:Lovelace;Ada;King;Countess;',
        'FN:Ada Lovelace',
        'ORG:Analytical\\, Engines\\; Ltd;R&D',
        'TITLE:Programmer',
        'EMAIL;TYPE=INTERNET,PREF:ada@example.com',
        'EMAIL;TYPE=INTERNET:ada@example.org',
        'TEL;TYPE=CELL,VOICE:+358 40 000 0000',
        'TEL;TYPE=WORK,VOICE:+358 9 000 0000',
        'ADR;TYPE=WORK:;;Street 1;Helsinki;;00100;Finland',
        'BDAY:1815-12-10',
        'NOTE:First line\\nSecond\\, with comma',
        'CATEGORIES:VIP,Math',
        'IMPP:sip:ada@example.com',
        'X-MS-IMADDRESS:ada-chat',
        'UID:contact-1',
        'REV:2026-01-02T03:04:05Z',
      ]),
    );
    // An address with no parts is not written.
    expect(lines.some((line) => line.startsWith('ADR;TYPE=HOME'))).toBe(false);
  });

  it('embeds the photo in base64 with its detected type', () => {
    const vcard = build_contact_vcard(CONTACT, { bytes: JPEG, format: detect_photo_format(JPEG) });
    expect(lines_of(vcard)).toContain(`PHOTO;ENCODING=b;TYPE=JPEG:${JPEG.toString('base64')}`);
  });

  it('names a contact with no name parts by its first address', () => {
    const lines = lines_of(
      build_contact_vcard(
        { id: 'c2', emailAddresses: [{ address: 'only@example.com' }] },
        undefined,
      ),
    );
    expect(lines).toContain('N:;;;;');
    expect(lines).toContain('FN:only@example.com');
  });

  it('writes a URL as stored, because a URI is not escaped text', () => {
    const url = 'https://example.com/a,b;c?q=1';
    expect(lines_of(build_contact_vcard({ id: 'c5', businessHomePage: url }, undefined))).toContain(
      `URL:${url}`,
    );
  });

  it('never lets a stored value start a new vCard line', () => {
    const vcard = build_contact_vcard(
      {
        id: 'c4',
        displayName: 'Evil\r\nEND:VCARD\r\nBEGIN:VCARD',
        imAddresses: ['sip:a@example.com\r\nNOTE:injected'],
        businessHomePage: 'https://example.com\r\nNOTE:injected',
        birthday: '1990-01-01\r\nNOTE:x',
        lastModifiedDateTime: '2026-01-01T00:00:00Z\r\nNOTE:x',
      },
      undefined,
    );
    const lines = vcard.split('\r\n').filter((line) => line !== '');
    expect(lines.filter((line) => line === 'END:VCARD')).toHaveLength(1);
    expect(lines.some((line) => line.startsWith('NOTE:'))).toBe(false);
  });

  it('keeps a long line within 75 octets per physical line', () => {
    const vcard = build_contact_vcard({ id: 'c3', personalNotes: 'ä'.repeat(500) }, undefined);
    expect(vcard.split('\r\n').every((line) => Buffer.byteLength(line) <= 75)).toBe(true);
  });
});

describe('detect_photo_format', () => {
  it('recognises JPEG, PNG and GIF and nothing else', () => {
    expect(detect_photo_format(JPEG)?.extension).toBe('jpg');
    expect(detect_photo_format(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d]))?.extension).toBe('png');
    expect(detect_photo_format(Buffer.from('GIF89a'))?.extension).toBe('gif');
    expect(detect_photo_format(Buffer.from('not an image'))).toBeUndefined();
  });
});
