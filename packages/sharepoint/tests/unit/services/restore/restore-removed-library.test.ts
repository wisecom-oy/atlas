import 'reflect-metadata';

import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type {
  DriveUploadTarget,
  SharePointDocumentLibrary,
  SharePointManifestEntry,
  SharePointRestoreOptions,
  SharePointRestoreResult,
  SharePointSnapshotManifest,
} from '@wisecom/atlas-types';
import { stub_drive_restore_connector } from '@wisecom/atlas-types/testing/drive/stub-drive-restore-connector';
import { stub_owner_leases } from '@wisecom/atlas-types/testing/stub-owner-leases';
import { drive_chain_reads } from '@wisecom/atlas-types/testing/snapshot-manifests/stub-drive-manifest-chain';
import { readable_manifests } from '@wisecom/atlas-types/testing/snapshot-manifests/readable-listing';
import { in_memory_tenant_context } from '@wisecom/atlas-types/testing/tenant-context/in-memory-tenant-context';
import { tenant_factory_for } from '@wisecom/atlas-types/testing/tenant-context/stub-tenant-context-factory';
import { SharePointRestoreService } from '@/services/restore/restore.service';

/**
 * Issue #1164: a restore to the source site used each file's recorded drive id without checking
 * that the library still exists, so a library deleted and created again got none of its files.
 */
const SITE =
  'contoso.sharepoint.com,00000000-0000-0000-0000-00000000aaaa,00000000-0000-0000-0000-00000000aaab';

interface EntrySpec {
  readonly drive_id: string;
  readonly library_name?: string;
  readonly file_name?: string;
  readonly backup_at?: string;
}

function entry_of(spec: EntrySpec): SharePointManifestEntry {
  const file_name = spec.file_name ?? 'report.docx';
  const file_id = `${spec.drive_id}/${file_name}`;
  return {
    file_id,
    file_name,
    parent_path: '/Plans',
    size_bytes: file_id.length,
    change_type: 'created',
    backup_at: '2026-11-01T00:00:00.000Z',
    storage_key: `sharepoint/data/${file_id}`,
    checksum: createHash('sha256').update(file_id).digest('hex'),
    ...spec,
  };
}

interface SiteState {
  readonly libraries: SharePointDocumentLibrary[] | Error;
  /** Whether a library the listing leaves out still answers by id. */
  readonly unlisted_exists?: boolean | Error;
}

interface Upload {
  readonly drive_id: string;
  readonly file_name: string;
  readonly content: string;
}

/** Restores the entries to their own site and returns the result with each upload it made. */
async function restore_to_own_site(
  specs: EntrySpec[],
  site: SiteState,
  options: Partial<SharePointRestoreOptions> = {},
): Promise<{ result: SharePointRestoreResult; uploads: Upload[] }> {
  const store = in_memory_tenant_context('tenant-1');
  const entries = specs.map(entry_of);
  for (const { storage_key, file_id } of entries) {
    store.set_raw(storage_key!, store.ctx.encrypt(Buffer.from(file_id), storage_key!));
  }
  const manifest = {
    snapshot_id: 'snap-1',
    site_id: SITE,
    created_at: new Date('2026-11-01T00:00:00.000Z'),
    entries,
  } as unknown as SharePointSnapshotManifest;
  const uploads: Upload[] = [];
  const { libraries, unlisted_exists } = site;
  const connector = {
    ...stub_drive_restore_connector([]).connector,
    list_document_libraries: vi.fn(async () => {
      if (libraries instanceof Error) throw libraries;
      return libraries;
    }),
    document_library_exists: vi.fn(async () => {
      if (unlisted_exists instanceof Error) throw unlisted_exists;
      return unlisted_exists === true;
    }),
    upload_small_file: async (target: DriveUploadTarget, content: Buffer) => {
      uploads.push({
        drive_id: target.drive_id,
        file_name: target.file_name,
        content: content.toString(),
      });
      return `${target.drive_id}/new`;
    },
  };
  const service = new SharePointRestoreService(
    tenant_factory_for(store.ctx),
    connector as never,
    {
      find_by_snapshot: vi.fn().mockResolvedValue(manifest),
      list_readable_snapshots_by_site: vi.fn().mockResolvedValue(readable_manifests([])),
      ...drive_chain_reads('sharepoint'),
    } as never,
    stub_owner_leases().leases,
  );
  const result = await service.restore_sharepoint('tenant-1', SITE, {
    snapshot_id: 'snap-1',
    ...options,
  });
  return { result, uploads };
}

const DOCUMENTS = { drive_id: 'drive-docs', drive_name: 'Documents' };
const NEW_PROJECTS = { drive_id: 'drive-new', drive_name: 'Projects' };
const OLD_FILE = { drive_id: 'drive-old', library_name: 'Projects' };

function drives_of(uploads: Upload[]): string[] {
  return uploads.map((upload) => upload.drive_id);
}

describe('SharePoint restore of a deleted library to its own site (issue #1164)', () => {
  it('writes into the library created again under the same name', async () => {
    const { result, uploads } = await restore_to_own_site(
      [OLD_FILE, { drive_id: 'drive-docs', library_name: 'Documents' }],
      { libraries: [DOCUMENTS, NEW_PROJECTS] },
    );

    expect(result).toMatchObject({ files_restored: 2, files_skipped: 0, errors: [] });
    expect(drives_of(uploads)).toEqual(['drive-new', 'drive-docs']);
  });

  it('matches the name the library had last, whichever file comes first', async () => {
    const renamed = [
      { ...OLD_FILE, library_name: 'Drafts', backup_at: '2026-10-01T00:00:00.000Z' },
      { ...OLD_FILE, file_name: 'newer.docx', backup_at: '2026-11-01T00:00:00.000Z' },
    ];

    const { uploads } = await restore_to_own_site(renamed, { libraries: [NEW_PROJECTS] });
    const filtered = await restore_to_own_site(
      renamed,
      { libraries: [NEW_PROJECTS, { drive_id: 'drive-drafts', drive_name: 'Drafts' }] },
      { file_filter: ['/Plans/report.docx'] },
    );

    expect(drives_of(uploads)).toEqual(['drive-new', 'drive-new']);
    expect(drives_of(filtered.uploads)).toEqual(['drive-new']);
  });

  it('names the missing library once when no library matches, even a lone one', async () => {
    const { result, uploads } = await restore_to_own_site(
      [OLD_FILE, { ...OLD_FILE, file_name: 'plan.docx' }],
      { libraries: [DOCUMENTS] },
    );

    expect(uploads).toEqual([]);
    expect(result).toMatchObject({ files_restored: 0, files_skipped: 2 });
    expect(result.errors).toEqual([
      expect.stringMatching(/library "Projects" .*no longer exists.*"Documents"/i),
    ]);
  });

  it('refuses to pick between two libraries with that name', async () => {
    const { result, uploads } = await restore_to_own_site([OLD_FILE], {
      libraries: [NEW_PROJECTS, { drive_id: 'drive-other', drive_name: 'projects' }],
    });

    expect(uploads).toEqual([]);
    expect(result.errors).toEqual([expect.stringMatching(/2 libraries .*"Projects"/)]);
  });

  it('names a library recorded without a name by its id', async () => {
    const { result } = await restore_to_own_site([{ drive_id: 'drive-old' }], {
      libraries: [DOCUMENTS],
    });

    expect(result.errors).toEqual([expect.stringContaining('drive-old')]);
  });

  it('never replaces a file of the new library with the deleted one at the same path', async () => {
    const both = [{ drive_id: 'drive-new', library_name: 'Projects' }, OLD_FILE];

    const { result, uploads } = await restore_to_own_site(
      both,
      { libraries: [NEW_PROJECTS] },
      { in_place: true, conflict_behavior: 'replace' },
    );

    expect(uploads.map((upload) => upload.content)).toEqual(['drive-new/report.docx']);
    expect(result).toMatchObject({ files_restored: 1, files_skipped: 1 });
    expect(result.errors).toEqual([expect.stringContaining('/Plans/report.docx')]);
  });

  it('keeps both files when conflicts are renamed', async () => {
    const both = [{ drive_id: 'drive-new', library_name: 'Projects' }, OLD_FILE];

    const { uploads } = await restore_to_own_site(both, { libraries: [NEW_PROJECTS] });

    expect(uploads).toHaveLength(2);
  });
});

describe('SharePoint restore of a library that may still exist (issue #1164)', () => {
  const RENAMED = { drive_id: 'drive-old', drive_name: 'Archive' };
  const unavailable = Object.assign(new Error('Service Unavailable'), { statusCode: 503 });

  it.each<[string, SiteState]>([
    ['was renamed and kept its id', { libraries: [RENAMED, NEW_PROJECTS] }],
    ['is left out of the listing', { libraries: [NEW_PROJECTS], unlisted_exists: true }],
    ['cannot be read by id', { libraries: [NEW_PROJECTS], unlisted_exists: unavailable }],
    ['cannot be listed', { libraries: unavailable }],
  ])('writes into the recorded library when it %s', async (_case, site) => {
    const { result, uploads } = await restore_to_own_site([OLD_FILE], site);

    expect(result).toMatchObject({ files_restored: 1, errors: [] });
    expect(drives_of(uploads)).toEqual(['drive-old']);
  });
});
