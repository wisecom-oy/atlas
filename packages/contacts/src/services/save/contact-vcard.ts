import {
  escape_text_value,
  join_content_lines,
} from '@wisecom/atlas-core/services/shared/content-line';
import { is_record } from '@/services/shared/json-record';
import type { ContactPhotoFormat } from '@/services/save/contact-photo-format';

type JsonRecord = Readonly<Record<string, unknown>>;

/**
 * The shapes a value written without text escaping must have. Stored JSON is data, so a value that
 * could carry a line break into the vCard is checked rather than trusted.
 */
const ISO_DATE = /^\d{4}-\d{2}-\d{2}(?:T|$)/;
const ISO_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T[\d:.]+(?:Z|[+-]\d{2}:\d{2})$/;

/** A stored photo ready to embed: its bytes and the format they were recognised as. */
export interface VCardPhoto {
  readonly bytes: Buffer;
  readonly format: ContactPhotoFormat | undefined;
}

/** A non-empty string field of the contact, or undefined. */
function text_field(contact: JsonRecord, field: string): string | undefined {
  const value = contact[field];
  return typeof value === 'string' && value.trim() !== '' ? value : undefined;
}

/** The non-empty strings of an array field. */
function text_list(contact: JsonRecord, field: string): string[] {
  const value = contact[field];
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string' && item.trim() !== '');
}

/** A structured value: each component escaped, components joined by `;`. */
function components(values: readonly (string | undefined)[]): string {
  return values.map((value) => escape_text_value(value ?? '')).join(';');
}

/**
 * A URI property, written as stored: a URI is not TEXT, so escaping its commas or semicolons would
 * change it. A value with a line break is left to the JSON, because it could start a new line.
 */
function uri_line(name: string, value: string | undefined): string[] {
  return value === undefined || /[\r\n]/.test(value) ? [] : [`${name}:${value}`];
}

function text_line(name: string, value: string | undefined): string[] {
  return value === undefined ? [] : [`${name}:${escape_text_value(value)}`];
}

/** The name to show for a contact: its display name, else the name parts, else its first address. */
function formatted_name(contact: JsonRecord): string {
  const parts = ['givenName', 'middleName', 'surname']
    .map((field) => text_field(contact, field))
    .filter((part): part is string => part !== undefined);
  return (
    text_field(contact, 'displayName') ??
    (parts.length > 0 ? parts.join(' ') : undefined) ??
    text_field(contact, 'fileAs') ??
    email_addresses(contact)[0] ??
    '(no name)'
  );
}

function email_addresses(contact: JsonRecord): string[] {
  const value = contact['emailAddresses'];
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => (is_record(item) ? item['address'] : undefined))
    .filter((address): address is string => typeof address === 'string' && address.trim() !== '');
}

function name_lines(contact: JsonRecord): string[] {
  const name = components(
    ['surname', 'givenName', 'middleName', 'title', 'generation'].map((field) =>
      text_field(contact, field),
    ),
  );
  return [
    `N:${name}`,
    `FN:${escape_text_value(formatted_name(contact))}`,
    ...text_line('NICKNAME', text_field(contact, 'nickName')),
  ];
}

function organization_lines(contact: JsonRecord): string[] {
  const company = text_field(contact, 'companyName');
  const department = text_field(contact, 'department');
  const org =
    company === undefined && department === undefined
      ? []
      : [`ORG:${components([company, department])}`];
  return [
    ...org,
    ...text_line('TITLE', text_field(contact, 'jobTitle')),
    ...text_line('ROLE', text_field(contact, 'profession')),
    ...text_line('X-MS-MANAGER', text_field(contact, 'manager')),
    ...text_line('X-MS-ASSISTANT', text_field(contact, 'assistantName')),
  ];
}

function communication_lines(contact: JsonRecord): string[] {
  const phone = (type: string, number: string): string =>
    `TEL;TYPE=${type}:${escape_text_value(number)}`;
  const mobile = text_field(contact, 'mobilePhone');
  return [
    ...email_addresses(contact).map(
      (address, index) =>
        `EMAIL;TYPE=INTERNET${index === 0 ? ',PREF' : ''}:${escape_text_value(address)}`,
    ),
    ...(mobile === undefined ? [] : [phone('CELL,VOICE', mobile)]),
    ...text_list(contact, 'businessPhones').map((number) => phone('WORK,VOICE', number)),
    ...text_list(contact, 'homePhones').map((number) => phone('HOME,VOICE', number)),
    // RFC 4770 IMPP takes a URI; anything else is kept under Outlook's own property.
    ...text_list(contact, 'imAddresses').map((address) =>
      /^[a-z][a-z0-9+.-]*:\S*$/i.test(address)
        ? `IMPP:${address}`
        : `X-MS-IMADDRESS:${escape_text_value(address)}`,
    ),
    ...uri_line('URL', text_field(contact, 'businessHomePage')),
  ];
}

/** `ADR` takes post office box, extended address, street, locality, region, postal code, country. */
function address_line(contact: JsonRecord, field: string, type: string | undefined): string[] {
  const address = contact[field];
  if (!is_record(address)) return [];
  const parts = ['street', 'city', 'state', 'postalCode', 'countryOrRegion'].map((key) => {
    const value = address[key];
    return typeof value === 'string' && value.trim() !== '' ? value : undefined;
  });
  if (parts.every((part) => part === undefined)) return [];
  const params = type === undefined ? '' : `;TYPE=${type}`;
  return [`ADR${params}:${components([undefined, undefined, ...parts])}`];
}

function personal_lines(contact: JsonRecord): string[] {
  const birthday = text_field(contact, 'birthday');
  const categories = text_list(contact, 'categories');
  return [
    ...address_line(contact, 'businessAddress', 'WORK'),
    ...address_line(contact, 'homeAddress', 'HOME'),
    ...address_line(contact, 'otherAddress', undefined),
    // Graph stores a birthday at noon UTC, so the date part is the birthday in every zone.
    ...(birthday === undefined || !ISO_DATE.test(birthday)
      ? []
      : [`BDAY:${birthday.slice(0, 10)}`]),
    ...text_line('X-MS-SPOUSE', text_field(contact, 'spouseName')),
    ...text_line('NOTE', text_field(contact, 'personalNotes')),
    ...(categories.length > 0
      ? [`CATEGORIES:${categories.map((category) => escape_text_value(category)).join(',')}`]
      : []),
  ];
}

function photo_line(photo: VCardPhoto | undefined): string[] {
  if (photo === undefined) return [];
  const type = photo.format === undefined ? '' : `;TYPE=${photo.format.vcard_type}`;
  return [`PHOTO;ENCODING=b${type}:${photo.bytes.toString('base64')}`];
}

/**
 * One contact as a vCard 3.0 document, the version Outlook, Apple Contacts, Google Contacts and
 * Android all import. The properties vCard has a place for are mapped; everything Graph stored is
 * in the contact's JSON beside it.
 */
export function build_contact_vcard(contact: JsonRecord, photo: VCardPhoto | undefined): string {
  const modified = text_field(contact, 'lastModifiedDateTime');
  return join_content_lines([
    'BEGIN:VCARD',
    'VERSION:3.0',
    ...name_lines(contact),
    ...organization_lines(contact),
    ...communication_lines(contact),
    ...personal_lines(contact),
    ...photo_line(photo),
    ...text_line('UID', text_field(contact, 'id')),
    ...(modified === undefined || !ISO_TIMESTAMP.test(modified) ? [] : [`REV:${modified}`]),
    'END:VCARD',
  ]);
}
