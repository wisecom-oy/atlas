import { describe, expect, it } from 'vitest';
import {
  format_email_address,
  format_item_body,
  format_recipient,
  format_recipients,
} from '@/commands/shared/graph-field-format';

/** The formatting `atlas outlook read` used before it moved here, kept as it was (#1054). */
describe('format_item_body', () => {
  it.each([
    [undefined, '(no body)'],
    [null, '(no body)'],
    ['text', '(no body)'],
    [[], '(empty body)'],
    [{}, '(empty body)'],
    [{ contentType: 'text', content: '' }, '(empty body)'],
  ])('reads %j as %s', (body, expected) => {
    expect(format_item_body(body)).toBe(expected);
  });

  it('returns text content as stored and converts HTML to text', () => {
    expect(format_item_body({ contentType: 'text', content: 'Plain body' })).toBe('Plain body');
    expect(format_item_body({ contentType: 'HTML', content: '<p>Hello</p>' })).toBe('Hello');
  });
});

describe('recipient formatting', () => {
  it('writes a name that differs from the address as Name <address>', () => {
    const recipient = { emailAddress: { name: 'Example User', address: 'user@example.com' } };
    expect(format_recipient(recipient)).toBe('Example User <user@example.com>');
    expect(format_email_address({ name: 'user@example.com', address: 'user@example.com' })).toBe(
      'user@example.com',
    );
  });

  it('reads a recipient without an address as unknown, and no recipients as empty', () => {
    expect(format_recipient([])).toBe('(unknown)');
    expect(format_recipient({ emailAddress: 'user@example.com' })).toBe('(unknown)');
    expect(format_recipients([])).toBe('');
    expect(format_recipients(undefined)).toBe('');
  });
});
