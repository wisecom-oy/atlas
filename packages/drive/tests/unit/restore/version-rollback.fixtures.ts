import { stub_owner_leases } from '@wisecom/atlas-types/testing/stub-owner-leases';
import { readable_indexes } from '@wisecom/atlas-types/testing/snapshot-manifests/readable-listing';
import { expect, vi } from 'vitest';
import type {
  DriveUploadOptions,
  DriveUploadTarget,
  DriveVersionRestoreOptions,
  TenantContext,
  TenantContextFactory,
} from '@wisecom/atlas-types';
import type { DriveFileVersionIndexView, DriveFileVersionRecord } from '@/drive-ports';
import { restore_drive_version, type DriveVersionRestoreDeps } from '@/restore/version-restore';

/** Midnight UTC of a day in March 2026. */
export const march = (day: number): string =>
  `2026-03-${String(day).padStart(2, '0')}T00:00:00.000Z`;

interface RowSpec {
  /** Days in March 2026: when the backup recorded the row, and when the content was modified. */
  readonly seen: number;
  readonly modified?: number | undefined;
  readonly path?: string;
  readonly drive_id?: string;
  readonly deleted?: true;
  /** What the version holds; the file ID by default. */
  readonly content?: string;
}

/** One row of a file's history. The content of every version is its file ID, or `content`. */
function row(file_id: string, spec: RowSpec): DriveFileVersionRecord {
  const path = spec.path ?? '/Plans/Report.docx';
  const cut = path.lastIndexOf('/');
  return {
    snapshot_id: `snap-${spec.seen}`,
    backup_at: march(spec.seen),
    drive_id: spec.drive_id ?? 'drive-1',
    file_name: path.slice(cut + 1),
    parent_path: path.slice(0, cut) || '/',
    size_bytes: 7,
    change_type: spec.deleted ? 'deleted' : 'updated',
    ...(spec.deleted ? {} : { storage_key: `key-${file_id}`, checksum: spec.content ?? file_id }),
    ...(spec.modified !== undefined && { last_modified_at: march(spec.modified) }),
  };
}

/** A file and its history, oldest row first. */
export function file(file_id: string, ...rows: RowSpec[]): DriveFileVersionIndexView {
  return { file_id, versions: rows.map((spec) => row(file_id, spec)) };
}

/** Rolls the files back into drives that keep each upload by `drive:/path`, in upload order. */
export async function roll_back(
  indexes: readonly DriveFileVersionIndexView[],
  options: DriveVersionRestoreOptions,
) {
  const uploads: string[] = [];
  const taken = new Set<string>();
  const deps: DriveVersionRestoreDeps = {
    workload: 'onedrive',
    tenant_factory: {
      create_readonly: async () => ({ destroy: vi.fn() }) as unknown as TenantContext,
    } as unknown as TenantContextFactory,
    leases: stub_owner_leases().leases,
    connector: {
      upload_small_file: async (
        { drive_id, parent_id, file_name }: DriveUploadTarget,
        content: Buffer,
        { conflict_behavior }: DriveUploadOptions = {},
      ) => {
        const path = `${drive_id}:${parent_id}/${file_name}`;
        if (taken.has(path.toLowerCase()) && conflict_behavior !== 'replace') {
          throw Object.assign(new Error('Name already exists'), { statusCode: 409 });
        }
        taken.add(path.toLowerCase());
        uploads.push(`${path} = ${content.toString()}`);
        return path;
      },
      upload_large_file: vi.fn(),
    },
    list_indexes: async () => readable_indexes([...indexes]),
    download_blob: async (_ctx, version) => ({
      kind: 'readable',
      content: Buffer.from(version.checksum ?? ''),
    }),
    ensure_folder_path: async (_drive, parent_path) => parent_path,
  };
  const result = await restore_drive_version(deps, 'tenant-1', 'owner-1', options);
  return { uploads, result };
}

/** An in-place rollback to a day in March 2026, checked to be the same in either index order. */
export async function roll_back_in_place(
  indexes: readonly DriveFileVersionIndexView[],
  cutoff_day: number,
  path_prefix?: string,
) {
  const options = {
    before: new Date(march(cutoff_day)),
    placement: 'in-place',
    ...(path_prefix !== undefined && { path_prefix }),
  } as const;
  const outcome = await roll_back(indexes, options);
  const reversed = await roll_back([...indexes].reverse(), options);
  expect([...reversed.uploads].sort()).toEqual([...outcome.uploads].sort());
  expect([...reversed.result.errors].sort()).toEqual([...outcome.result.errors].sort());
  return outcome;
}
