import 'reflect-metadata';

import { afterEach, describe, expect, it, vi } from 'vitest';
import { logger } from '@wisecom/atlas-core/utils/logger';
import type { ContactManifestEntry } from '@wisecom/atlas-types';
import { fake_connector } from '@wisecom/atlas-types/testing/contacts/stub-contacts-ports';
import { stub_tenant_context } from '@wisecom/atlas-types/testing/tenant-context/stub-tenant-context';

import { capture_contact_photo } from '@/services/backup/contact-photo-capture';

// Issue #1145: the warning repeated the contact's display name on every run until the answer was
// confirmed, although `contacts list` hides the same name unless `-N` is passed.

const ENTRY = {
  contact_id: 'contact-id-1',
  folder_id: 'f1',
  display_name: 'Example Contact',
  checksum: 'sum-1',
} as ContactManifestEntry;

afterEach(() => {
  vi.restoreAllMocks();
});

describe('the "not found" photo warning (issue #1145)', () => {
  it('names neither the contact nor its ID, and gives the ID at debug level only', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    const debug = vi.spyOn(logger, 'debug').mockImplementation(() => {});
    const { connector } = fake_connector();
    connector.fetch_contact_photo = async () => undefined;

    await capture_contact_photo(
      { ctx: stub_tenant_context().ctx, connector, tenant_id: 't-1', mailbox_id: 'mailbox-1' },
      ENTRY,
      undefined,
    );

    const warned = warn.mock.calls.map((call) => String(call[0]));
    expect(warned).toHaveLength(1);
    expect(warned[0]).toContain('answered "not found"; requesting it again next run');
    expect(warned[0]).not.toContain('Example Contact');
    expect(warned[0]).not.toContain('contact-id-1');
    const debugged = debug.mock.calls.map((call) => String(call[0])).join('\n');
    expect(debugged).toContain('contact-id-1');
    expect(debugged).not.toContain('Example Contact');
  });
});
