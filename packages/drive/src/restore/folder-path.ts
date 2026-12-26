import type { DriveRef } from '@wisecom/atlas-types';
import { is_active_run_cancelled } from '@wisecom/atlas-core/services/shared/graph-traffic/graph-request-context';
import type { RestoreWriteRefusals } from '@wisecom/atlas-core/services/shared/restore-target/restore-write-refusals';
import { logger } from '@wisecom/atlas-core/utils/logger';
import { is_restore_run_refusal } from '@/restore/restore-run-refusal';

/** The one connector call folder creation needs. */
export interface DriveFolderCreator {
  create_folder(drive: DriveRef, parent_id: string, name: string): Promise<string>;
}

/**
 * Resolves a restore-side path to a drive item id, creating the folders that are missing.
 *
 * `folder_ids` is the per-restore memo, so a restore root shared by every entry is created once
 * rather than once per file. Keys are `drive_id:path`, never the path alone: one snapshot spans
 * several drives or libraries, and the same path means a different folder in each. Keying by path
 * made a restore write the second drive's files into the first drive's folder, silently, because
 * the memo answered before the create call was ever made (issue #316).
 *
 * Every folder is created in `drive`, which a restore builds from its target owner and drive.
 *
 * Returns undefined when a segment could not be created; the caller reports that entry as
 * skipped, which is what keeps one over-long path from aborting the whole run.
 */
export async function ensure_drive_folder_path(
  connector: DriveFolderCreator,
  drive: DriveRef,
  path: string,
  folder_ids: Map<string, string>,
): Promise<string | undefined> {
  const { drive_id } = drive;
  const normalized = path.length === 0 || path === '.' ? '/' : path;
  const cache_key = `${drive_id}:${normalized}`;
  const cached = folder_ids.get(cache_key);
  if (cached !== undefined) return cached;

  if (normalized === '/') {
    folder_ids.set(cache_key, 'root');
    return 'root';
  }

  const segments = normalized.split('/').filter(Boolean);
  let current_path = '';
  let parent_id = 'root';

  for (const segment of segments) {
    current_path = current_path ? `${current_path}/${segment}` : `/${segment}`;
    const segment_key = `${drive_id}:${current_path}`;
    const known = folder_ids.get(segment_key);
    if (known !== undefined) {
      parent_id = known;
      continue;
    }

    const folder_id = await create_folder_segment(
      connector,
      { drive, parent_id, segment },
      current_path,
    );
    if (folder_id === undefined) return undefined;
    folder_ids.set(segment_key, folder_id);
    parent_id = folder_id;
  }

  return parent_id;
}

/** Where one folder segment is created. */
interface FolderSegment {
  readonly drive: DriveRef;
  readonly parent_id: string;
  readonly segment: string;
}

/**
 * Creates one folder segment, or logs why it could not and returns undefined. A create cut short
 * by Ctrl+C is the run stopping, not a path that cannot exist, so it is rethrown (issue #682). So
 * is a refusal of every restore write, such as a missing grant, which ends the restore (#871).
 */
async function create_folder_segment(
  connector: DriveFolderCreator,
  at: FolderSegment,
  current_path: string,
): Promise<string | undefined> {
  try {
    return await connector.create_folder(at.drive, at.parent_id, at.segment);
  } catch (err) {
    if (is_active_run_cancelled() || is_restore_run_refusal(err)) throw err;
    logger.warn(
      `Failed to create folder ${current_path} in drive ${at.drive.drive_id}: ${err instanceof Error ? err.message : String(err)}`,
    );
    return undefined;
  }
}

/** The folder creates of `connector`, each one Graph accepted noted on `refusals`. */
export function folder_creator_noting_accepted(
  connector: DriveFolderCreator,
  refusals: RestoreWriteRefusals,
): DriveFolderCreator {
  return {
    create_folder: async (drive, parent_id, name): Promise<string> => {
      const folder_id = await connector.create_folder(drive, parent_id, name);
      refusals.record_accepted_write();
      return folder_id;
    },
  };
}

/**
 * How many folders the restore actually created, from the memo.
 *
 * The memo also holds one root marker per drive, keyed `<drive_id>:/` with the value `root`,
 * which the run did not create. Both providers previously corrected for that with a constant,
 * which was right for exactly one drive.
 */
export function count_created_folders(folder_ids: ReadonlyMap<string, string>): number {
  let created = 0;
  for (const [key, id] of folder_ids) {
    if (id === 'root' && key.endsWith(':/')) continue;
    created++;
  }
  return created;
}
