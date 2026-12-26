import { AuthError } from '@wisecom/atlas-types';
import { is_item_unavailable } from '@wisecom/atlas-core/services/shared/graph-traffic/graph-item-attribution';
import { logger } from '@wisecom/atlas-core/utils/logger';
import { describe_graph_error, graph_status_of } from '@wisecom/atlas-m365-graph';
import type { DriveDeltaItem, DriveFileVersion } from '@/drive-ports';
import type { VersionCaptureScope } from '@/versioning/version-capture-scope';

/** A file's version list, or why Graph did not return it. */
export type VersionListRead =
  | { readonly versions: readonly DriveFileVersion[] }
  /** One line that names the file, for the run's errors. */
  | { readonly failure: string };

/**
 * Lists a file's versions. A list Graph refuses, or keeps failing while it answers other calls, is
 * this file's own failure: the file's content is still backed up, and its versions stay owed to the
 * next run (issue #1161). A Graph outage, a rejected token and a cancelled run are thrown.
 */
export async function read_version_list(
  scope: VersionCaptureScope,
  item: DriveDeltaItem,
): Promise<VersionListRead> {
  try {
    return { versions: await scope.connector.list_file_versions(item.drive_id, item.item_id) };
  } catch (err) {
    if (scope.abort_signal?.aborted === true || !is_failure_of_one_file(err)) throw err;
    const failure =
      `Version list of ${item.file_name} (${item.item_id}) could not be read, ` +
      `retried by the next run: ${describe_graph_error(err)}`;
    logger.warn(failure);
    return { failure };
  }
}

/** True for a budget spent on this file alone, or a 4xx or permanent 5xx answer about it. */
function is_failure_of_one_file(err: unknown): boolean {
  if (is_item_unavailable(err)) return true;
  if (err instanceof AuthError) return false;
  const status = graph_status_of(err);
  return status !== undefined && status >= 400 && status !== 401;
}
