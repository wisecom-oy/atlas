import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Container } from 'inversify';
import 'reflect-metadata';
import { CATALOG_USE_CASE_TOKEN, type AttachmentEntry } from '@wisecom/atlas-types';
import { ATLAS_CONFIG_TOKEN } from '@wisecom/atlas-core';
import {
  capture_stdout,
  type CapturedStdout,
} from '@wisecom/atlas-types/testing/process-io/captured-stdout';
import { execute_outlook_read } from '@/commands/outlook/catalog.handlers';

let read_message: ReturnType<typeof vi.fn>;
let container: Container;
let stdout: CapturedStdout;

function attachment(overrides: Partial<AttachmentEntry>): AttachmentEntry {
  return {
    attachment_id: 'att-1',
    name: 'report.pdf',
    content_type: 'application/pdf',
    size_bytes: 2048,
    storage_key: 'content/att-1',
    checksum: 'sha256',
    is_inline: false,
    ...overrides,
  };
}

async function read_legacy(
  message: Record<string, unknown>,
  attachments: AttachmentEntry[] = [],
): Promise<string> {
  read_message.mockResolvedValue({ raw: Buffer.from('{}'), message, attachments });
  await execute_outlook_read(container, { snapshot: 'snap-1', message: '3' });
  return stdout.text();
}

beforeEach(() => {
  read_message = vi.fn();
  container = new Container();
  container.bind(CATALOG_USE_CASE_TOKEN).toConstantValue({ read_message });
  container.bind(ATLAS_CONFIG_TOKEN).toConstantValue({ tenant_id: 'tenant-1' });
  stdout = capture_stdout();
});

afterEach(() => {
  stdout.restore();
  vi.restoreAllMocks();
});

describe('execute_outlook_read on a legacy Graph JSON entry', () => {
  it('prints the header fields, the Cc line and the text of an HTML body', async () => {
    const text = await read_legacy({
      subject: 'Quarterly numbers',
      from: { emailAddress: { name: 'Sender Example', address: 'sender@example.com' } },
      toRecipients: [
        { emailAddress: { name: 'user@example.com', address: 'user@example.com' } },
        { emailAddress: { address: 'second@example.com' } },
      ],
      ccRecipients: [{ emailAddress: { name: 'Copy Example', address: 'copy@example.com' } }],
      receivedDateTime: '2026-05-01T08:00:00Z',
      body: { contentType: 'HTML', content: '<p>Hello <b>team</b></p>' },
    });

    expect(read_message).toHaveBeenCalledWith('tenant-1', 'snap-1', '3');
    expect(text).toMatch(/Subject:\s+Quarterly numbers/);
    expect(text).toContain('Sender Example <sender@example.com>');
    expect(text).toContain('user@example.com, second@example.com');
    expect(text).toMatch(/Cc:\s+Copy Example <copy@example.com>/);
    expect(text).toContain('2026-05-01T08:00:00Z');
    expect(text).toContain('Hello team');
    expect(text).not.toContain('<p>');
  });

  it('prints a plain text body as stored and leaves out an empty Cc line', async () => {
    const text = await read_legacy({
      subject: 'Plain',
      body: { contentType: 'text', content: 'Line <kept>' },
    });

    expect(text).toContain('Line <kept>');
    expect(text).not.toContain('Cc:');
  });

  it('marks a missing body, an empty body and an unknown sender', async () => {
    expect(await read_legacy({ from: 'not an object' })).toContain('(no body)');
    expect(stdout.text()).toMatch(/From:\s+\(unknown\)/);

    expect(await read_legacy({ from: {}, body: { content: '' } })).toContain('(empty body)');
  });

  it('shows a recipient with no name or address as unknown', async () => {
    const text = await read_legacy({ toRecipients: [{ emailAddress: {} }] });

    expect(text).toMatch(/To:\s+\(unknown\)/);
  });

  it('lists attachments with inline and not-backed-up markers', async () => {
    const text = await read_legacy({ subject: 'With files' }, [
      attachment({}),
      attachment({ name: 'logo.png', content_type: 'image/png', is_inline: true }),
      attachment({ name: 'huge.zip', storage_key: '' }),
      attachment({ name: 'empty.txt', storage_key: '', size_bytes: 0 }),
    ]);

    expect(text).toContain('Attachments (4):');
    expect(text).toContain('1. report.pdf');
    expect(text).toContain('application/pdf');
    expect(text).toContain('2.0 KB');
    expect(text).toMatch(/2\. logo\.png.*\(inline\)/);
    expect(text).toMatch(/3\. huge\.zip.*\[content not backed up\]/);
    expect(text).not.toMatch(/4\. empty\.txt.*\[content not backed up\]/);
  });

  it('prints no attachment section when the message has none', async () => {
    const text = await read_legacy({ subject: 'No files' });

    expect(text).not.toContain('Attachments (');
  });

  it('treats an absent message object as an empty message', async () => {
    read_message.mockResolvedValue({ raw: Buffer.from(''), attachments: [] });

    await execute_outlook_read(container, { snapshot: 'snap-1', message: '3', tenant: 't-2' });

    expect(read_message).toHaveBeenCalledWith('t-2', 'snap-1', '3');
    expect(stdout.text()).toContain('(no body)');
  });
});
