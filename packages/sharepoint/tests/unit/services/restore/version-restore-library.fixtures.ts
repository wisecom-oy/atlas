import 'reflect-metadata';

import { createHash } from 'node:crypto';
import { vi } from 'vitest';
import type {
  DriveUploadOptions,
  DriveUploadTarget,
  DriveVersionRestoreOptions,
  DriveVersionRestoreResult,
  SharePointDocumentLibrary,
  SharePointFileVersionIndex,
  SharePointManifestEntry,
} from '@wisecom/atlas-types';
import { stub_drive_restore_connector } from '@wisecom/atlas-types/testing/drive/stub-drive-restore-connector';
import { stub_owner_leases } from '@wisecom/atlas-types/testing/stub-owner-leases';
import { drive_chain_reads } from '@wisecom/atlas-types/testing/snapshot-manifests/stub-drive-manifest-chain';
import { readable_indexes } from '@wisecom/atlas-types/testing/snapshot-manifests/readable-listing';
import { in_memory_tenant_context } from '@wisecom/atlas-types/testing/tenant-context/in-memory-tenant-context';
import { tenant_factory_for } from '@wisecom/atlas-types/testing/tenant-context/stub-tenant-context-factory';
import { SharePointVersionRestoreService } from '@/services/restore/version-restore.service';

export const SITE =
  'contoso.sharepoint.com,00000000-0000-0000-0000-00000000aaaa,00000000-0000-0000-0000-00000000aaab';

/** One stored version. Its file id names its library, and its content names both and its date. */
export interface VersionSpec {
  readonly drive_id: string;
  readonly file_name?: string;
  readonly modified?: string;
  readonly backup_at?: string;
}

/** A snapshot, given newest first, or a manifest that cannot be read. */
export type SnapshotSpec = readonly Partial<SharePointManifestEntry>[] | 'damaged';

export interface SiteSpec {
  readonly libraries: SharePointDocumentLibrary[] | Error;
  /** How Graph answers for a library the listing leaves out; gone by default. */
  readonly unlisted_exists?: boolean | Error;
  readonly snapshots?: readonly SnapshotSpec[];
  /** Files already in the site, as `drive:/path`. */
  readonly live_files?: readonly string[];
}

export function file_id_of({ drive_id, file_name = 'report.docx' }: VersionSpec): string {
  return `${drive_id}-${file_name}`;
}

function content_of(spec: VersionSpec): string {
  return `${file_id_of(spec)}@${spec.modified ?? '2026-03-01T08:15:00.000Z'}`;
}

function index_of(spec: VersionSpec): SharePointFileVersionIndex {
  const content = content_of(spec);
  return {
    file_id: file_id_of(spec),
    site_id: SITE,
    versions: [
      {
        snapshot_id: 'snap-1',
        backup_at: spec.backup_at ?? '2026-03-02T00:00:00.000Z',
        drive_id: spec.drive_id,
        file_name: spec.file_name ?? 'report.docx',
        parent_path: '/Plans',
        version_id: '1.0',
        size_bytes: content.length,
        storage_key: `sharepoint/data/${content}`,
        checksum: createHash('sha256').update(content).digest('hex'),
        last_modified_at: spec.modified ?? '2026-03-01T08:15:00.000Z',
        change_type: 'updated',
      },
    ],
  };
}

/** Newest first, one day apart. */
function snapshots_of(specs: readonly SnapshotSpec[]) {
  const manifests = specs.map((entries, position) => ({
    snapshot_id: `snap-${specs.length - position}`,
    created_at: new Date(Date.UTC(2026, 3, 30 - position)),
    entries: entries === 'damaged' ? [] : entries,
  }));
  const unreadable_keys = specs.flatMap((entries, position) =>
    entries === 'damaged' ? [`snap-${specs.length - position}.json`] : [],
  );
  const readable = manifests.filter((_manifest, position) => specs[position] !== 'damaged');
  return vi.fn(async () => ({ manifests: readable, unreadable_keys }));
}

/**
 * Restores stored versions into a site that keeps its files by library and path, and refuses an
 * upload to a taken path with the `409` Graph answers unless the upload replaces.
 */
export async function restore_versions(
  versions: readonly VersionSpec[],
  site: SiteSpec,
  options: DriveVersionRestoreOptions = { before: new Date('2026-04-01T00:00:00Z') },
): Promise<{
  result: DriveVersionRestoreResult;
  files: Record<string, string>;
  list_snapshots: ReturnType<typeof snapshots_of>;
  library_exists: ReturnType<typeof vi.fn>;
}> {
  const store = in_memory_tenant_context('tenant-1');
  for (const spec of versions) {
    const key = `sharepoint/data/${content_of(spec)}`;
    store.set_raw(key, store.ctx.encrypt(Buffer.from(content_of(spec)), key));
  }
  const files = Object.fromEntries((site.live_files ?? []).map((path) => [path, 'live']));
  const { libraries, unlisted_exists = false } = site;
  const library_exists = vi.fn(async () => {
    if (unlisted_exists instanceof Error) throw unlisted_exists;
    return unlisted_exists;
  });
  const connector = {
    ...stub_drive_restore_connector([]).connector,
    list_document_libraries: async () => {
      if (libraries instanceof Error) throw libraries;
      return libraries;
    },
    document_library_exists: library_exists,
    upload_small_file: async (
      { drive_id, file_name }: DriveUploadTarget,
      content: Buffer,
      { conflict_behavior }: DriveUploadOptions = {},
    ) => {
      const path = `${drive_id}:/Plans/${file_name}`;
      if (files[path] !== undefined && conflict_behavior !== 'replace') {
        throw Object.assign(new Error('Name already exists'), { statusCode: 409 });
      }
      files[path] = content.toString();
      return path;
    },
  };
  const list_snapshots = snapshots_of(site.snapshots ?? []);
  const service = new SharePointVersionRestoreService(
    tenant_factory_for(store.ctx),
    connector as never,
    {
      list_readable_by_site: async () => readable_indexes(versions.map(index_of)),
    } as never,
    stub_owner_leases().leases,
    {
      list_readable_snapshots_by_site: list_snapshots,
      ...drive_chain_reads('sharepoint'),
    } as never,
  );
  const result = await service.restore_sharepoint_version('tenant-1', SITE, options);
  return { result, files, list_snapshots, library_exists };
}
